package dev.threert.play;

import android.app.Activity;
import android.content.*;
import android.hardware.input.InputManager;
import android.net.*;
import android.os.*;
import android.view.*;
import android.widget.*;
import android.util.Log;
import java.io.*;
import org.json.*;
import static dev.threert.play.Support.*;

public final class MainActivity extends Activity {
    private FrameLayout root;
    private SessionNotice notice;
    private RuntimeSurface runtime;
    private WebLayer web;
    private HandlerThread thread;
    private Handler owner;
    SharedPreferences store;
    private final Pad pad=new Pad(this::input);
    private InputManager devices;
    private JSONObject catalog,boot;
    private boolean library;
    private String selected="",target="native",quality="auto";
    private boolean direct;
    private int height=720;
    private boolean stopped;
    private static final int OPEN=71;
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        Support.verbose=development();
        devices=getSystemService(InputManager.class);
        devices.registerInputDeviceListener(pad,null);
        thread=new HandlerThread("ThreeRT-render", android.os.Process.THREAD_PRIORITY_DISPLAY);
        thread.start();
        owner=new Handler(thread.getLooper());
        store=getSharedPreferences("player",MODE_PRIVATE);
        try{android.net.http.HttpResponseCache.install(new File(getCacheDir(),"http"),256L<<20);}
        catch(IOException e){Log.w(TAG,"No persistent HTTP cache",e);}
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        immersive();
        // The web HUD, native surface and reference renderer share one measured
        // viewport. Letterbox the game once, without stretching any of its layers.
        root=new FrameLayout(this);
        FrameLayout window=new FrameLayout(this) {
            @Override protected void onMeasure(int widthSpec,int heightSpec) {
                int w=MeasureSpec.getSize(widthSpec),h=MeasureSpec.getSize(heightSpec);
                FrameLayout.LayoutParams bounds=(FrameLayout.LayoutParams)root.getLayoutParams();
                bounds.width=library ? w : Math.min(w,Math.round(h*16f/9f));
                bounds.height=library ? h : Math.min(h,Math.round(w*9f/16f));
                super.onMeasure(widthSpec,heightSpec);
            }
        };
        window.setBackgroundColor(0xff101218);
        window.addView(root,new FrameLayout.LayoutParams(-1,-1,Gravity.CENTER));
        setContentView(window);
        catalog=parse(text(this,"catalog.json"));
        height=resolution(store.getInt("resolution",720));
        selected=store.getString("selected","");
        quality=store.getString("quality","auto");
        String id=getIntent().getStringExtra("game");
        JSONObject game=find(id);
        if(game!=null && !game.optString("slug").equals("open") && !game.optBoolean("roomRequired")){
            direct=true;
            height=resolution(option("resolution",height,540,1080));
            target=development() && "web".equals(getIntent().getStringExtra("renderer"))?"web":"native";
            launch(game,"web".equals(target)||"true".equals(getIntent().getStringExtra("benchmark")),null);
        } else library();
    }
    boolean hasRuntime(){return runtime!=null;}
    boolean development(){return Development.ENABLED&&(getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE)!=0;}
    void immersive() {
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN|View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            |View.SYSTEM_UI_FLAG_HIDE_NAVIGATION|View.SYSTEM_UI_FLAG_LAYOUT_STABLE|View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN|View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }
    @Override public void onWindowFocusChanged(boolean focus){
        super.onWindowFocusChanged(focus);
        if(focus)immersive();
        else pad.release();
    }
    private int resolution(int n) {return n==540||n==720||n==900||n==1080?n:720;}
    private int option(String key,int fallback,int min,int max) {
        try{return Math.max(min,Math.min(max,Integer.parseInt(getIntent().getStringExtra(key))));}
        catch(Exception e){return fallback;}
    }
    private JSONObject find(String slug){
        JSONArray games=catalog.optJSONArray("games");
        for(int i=0;i<games.length();i++){
            JSONObject game=games.optJSONObject(i);
            if(game.optString("slug").equals(slug)||game.optString("trial","-").equals(slug))return game;
        }
        return null;
    }
    private void clean() {
        pad.clear();
        if(runtime!=null){runtime.dispose();runtime=null;}
        if(web!=null){web.close();web=null;}
        root.removeAllViews();
        notice=null;
    }
    private void library(){
        clean();
        library=true;
        target="native";
        direct=false;
        boot=json("catalog",catalog,"selected",selected,"quality",quality,"resolution",height);
        nativeSurface(null);
    }
    private void nativeSurface(byte[] local) {
        runtime=new RuntimeSurface(this,owner,boot,local);
        root.addView(runtime);
    }
    private void launch(JSONObject game,boolean bench,byte[] code) {
        selected=game.optString("slug");
        if(game.optBoolean("roomRequired")){
            // Only the official lobby issues tickets. Never create or join a room during a benchmark.
            if(!bench) {
                try { startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(game.optString("pageUrl")))); }
                catch(ActivityNotFoundException e){problem("No browser installed");}
            }
            input(json("type","status","busy",false,"message","Two signed-in friends required · Opens the official Meshy Land lobby"));
            return;
        }
        clean();library=false;
        String url=game.optString("playUrl","https://threert.invalid/"+selected+"/index.html");
        if(code!=null)url="https://threert.invalid/local/"+sha256(code)+"/index.html";
        if(!direct)store.edit().putString("selected",selected).putInt("resolution",height).putString("quality",quality).apply();
        String backend=bench&&development()?target:"native";
        String requested=direct&&development()?getIntent().getStringExtra("tune"):null;
        String tune="stock".equals(requested)||"bridge".equals(requested)?requested:"handheld";
        if(game.has("entry")){
            JSONObject revision=parse(text(this,"modules.json")).optJSONObject(selected);
            if(revision==null){problem("Missing verified game revision");return;}
            game=parse(game.toString());
            put(game,"revision",revision);
        }
        String baseline=direct&&development()?getIntent().getStringExtra("baseline"):null;
        boolean paced=("auto".equals(baseline)||"pace30".equals(baseline)||"pace60".equals(baseline))&&
            backend.equals("native")&&game.has("entry")&&tune.equals("handheld");
        String preset=direct&&development()?getIntent().getStringExtra("trial"):null;
        if (!java.util.Arrays.asList("original","lod","mobile","rapid").contains(preset))
            preset=!paced&&((direct&&bench)||!game.has("entry")||quality.equals("original"))?"original":
                !paced&&quality.equals("performance")||java.util.Arrays.asList("bull","derby","anatomy","candy","snowball").contains(game.optString("trial"))?"rapid":"mobile";
        boolean adaptive=paced||!bench&&"auto".equals(quality)&&game.has("entry")&&
            !(direct&&development()&&getIntent().hasExtra("trial"));
        boolean fixed=!adaptive&&(bench?!"adaptive".equals(baseline):game.has("entry"));
        // Start conservatively on low-memory devices. Use measured GPU time
        // to raise or lower the internal resolution once frames arrive.
        int initial=height;
        if(adaptive){
            android.app.ActivityManager am=getSystemService(android.app.ActivityManager.class);
            android.app.ActivityManager.MemoryInfo info=new android.app.ActivityManager.MemoryInfo();
            if(am!=null){
                am.getMemoryInfo(info);
                if(am.isLowRamDevice()||info.totalMem<=4L<<30)initial=Math.min(540,height);
            }
        }
        String debug=direct&&development()?getIntent().getStringExtra("debug"):null;
        boolean fastDisplay=!"stock".equals(tune)&&"native".equals(backend);
        int defaultLatency="queue2".equals(debug)?2:fastDisplay?3:2;
        boolean useWorker=!"sync".equals(debug)&&!"direct".equals(debug)&&(fastDisplay||"async".equals(debug)||"prefetch".equals(debug));
        boolean usePrefetch=!"sync".equals(debug)&&!"direct".equals(debug)&&!"async".equals(debug)&&((fastDisplay&&game.has("entry"))||"prefetch".equals(debug));
        boot=json("game",game,"url",url,"title",game.optString("title"),"resolution",height,"benchmark",bench,"renderer",backend,
            "runId",development()?getIntent().getStringExtra("runId"):null,
            "adaptive",adaptive,"initialHeight",initial,"targetFps","pace30".equals(baseline)?30:"pace60".equals(baseline)?60:0,
            "fixed",fixed,"preset",preset,"profile",development()&&bench&&"passes".equals(debug),
            "diagnostic",development()&&"true".equals(getIntent().getStringExtra("log")),
            "warmup",option("warmup",3000,0,30000),"duration",option("duration",12000,1000,120000),
            "frameLatency",direct&&development()?option("frameLatency",defaultLatency,1,3):defaultLatency,
            "presentWorker",useWorker,
            "prefetch",usePrefetch,
            "presentation",debug,
            "tune",tune,"seed",option("seed",71523,1,2147483647),"storage",bench?"{}":store.getString(url,"{}"));
        trace("Launch "+selected+" "+backend+" "+height+"p"+(bench?" test":""));
        if(Development.ENABLED&&backend.equals("web")) {
            put(boot,"probe",getIntent().getStringExtra("debug"));
            web=Development.reference(this,boot);
            root.addView(web);
        } else nativeSurface(code);
        notice=SessionNotice.loading(this,boot);
        root.addView(notice);
    }
    private boolean terminal(){return notice!=null && notice.terminal();}
    private void end(SessionNotice card) {
        if(stopped||terminal())return;
        drew();
        notice=card;
        pad.clear();
        // Keep the final presented buffer behind the card. Stop the owner now
        // and leave Surface destruction to the ordinary library/cleanup path.
        if(runtime!=null)runtime.pause(true);
        if(web!=null){
            WebLayer layer=web;
            // A failure can originate in WebChromeClient or suspend itself.
            // Let that callback unwind, and never pause a replacement session.
            root.post(()->{if(!stopped && notice==card && web==layer)layer.suspend();});
        }
        card.setOnClickListener(v->{if(notice==card&&!stopped)library();});
        root.addView(card);
    }
    void pageGone(WebLayer layer,boolean crashed) {
        if(web!=layer||stopped)return;
        web=null;
        if(runtime!=null){runtime.dispose();runtime=null;}
        problem(crashed?"HUD process crashed":"HUD process stopped by Android");
    }
    void problem(String problem) {
        if(stopped||terminal())return;
        Log.e(TAG,"Page error "+problem);
        JSONObject game=find(selected);
        end(SessionNotice.failure(this,game==null?"ThreeRT":game.optString("title"),problem));
    }
    void drew() {
        if(notice==null||terminal())return;
        root.removeView(notice);
        notice=null;
    }
    void message(JSONObject msg,boolean fromLibrary) {
        if(stopped||fromLibrary!=library||terminal())return;
        String type=msg.optString("type");
        if(library) {
            if(type.equals("exit")) {finish();return;}
            if(!type.equals("launch"))return;
            JSONObject game=find(msg.optString("slug"));
            if(game==null)return;
            target="native";
            height=resolution(msg.optInt("resolution",720));
            String setting=msg.optString("quality","auto");
            quality=setting.equals("original")||setting.equals("performance")?setting:"auto";
            if(game.optString("slug").equals("open")){
                Intent picker=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
                try{startActivityForResult(picker,OPEN);}catch(ActivityNotFoundException e){input(json("type","status","message","Files unavailable","busy",false));}
            }else launch(game,msg.optBoolean("benchmark"),null);
        } else if(type.equals("overlay")){
            if(web==null){
                web=new WebLayer(this,boot);
                root.addView(web);
                web.startHud();
            }
            web.overlay(msg);
        } else if(type.equals("status")) {
            trace("Status "+msg.optString("message"));
            if(notice!=null)notice.stage(msg.optString("message"));
        }
    }
    @Override protected void onActivityResult(int request,int result,Intent data){
        super.onActivityResult(request,result,data);
        if(request!=OPEN || !library)return;
        if(result!=RESULT_OK||data==null||data.getData()==null){
            input(json("type","status","busy",false,"message",""));return;
        }
        Uri file=data.getData();
        if(!"content".equals(file.getScheme())){problem("Select a document from Files.");return;}
        JSONObject origin=boot;
        new Thread(()->{
            try{
                byte[] source=bytes(getContentResolver().openInputStream(file),16<<20);
                runOnUiThread(()->{if(!stopped&&boot==origin&&!terminal())launch(find("open"),false,source);});
            }catch(Exception e){runOnUiThread(()->{if(boot==origin)problem(e.toString());});}
        },"ThreeRT-open").start();
    }
    void interrupted(JSONObject session) {
        if(stopped||session!=boot||terminal())return;
        end(SessionNotice.interrupted(this,session));
    }
    void result(JSONObject session,JSONObject msg) {
        if(stopped||session!=boot||terminal())return;
        end(SessionNotice.result(this,session,msg));
    }
    void input(JSONObject m) {
        if(terminal()){
            if("button".equals(m.optString("type")) && m.optBoolean("down")){
                String key=m.optString("code");
                if(key.equals("a")||key.equals("b")||key.equals("start"))library();
            }
            return;
        }
        // A publisher can present its own splash or menu before the first
        // WebGPU frame. Its first CSS layout also retires our loading view.
        if(!library&&notice!=null&&"layout".equals(m.optString("type")))drew();
        if(runtime!=null)runtime.deliver(m,null);
        else if(web!=null)web.control(m);
    }
    @Override public boolean dispatchKeyEvent(KeyEvent event) {
        int k=event.getKeyCode();
        if(k==KeyEvent.KEYCODE_BACK || k==KeyEvent.KEYCODE_BUTTON_MODE ||
                ((!library||terminal()) && k==KeyEvent.KEYCODE_BUTTON_THUMBL)) {
            if(event.getAction()==KeyEvent.ACTION_UP)onBackPressed();
            return true;
        }
        if(event.getKeyCode()==KeyEvent.KEYCODE_BUTTON_SELECT&&!library&&event.getAction()==KeyEvent.ACTION_DOWN&&event.getRepeatCount()==10){
            library();return true;
        }
        return pad.key(event)||super.dispatchKeyEvent(event);
    }
    @Override public boolean dispatchGenericMotionEvent(MotionEvent event) {
        return pad.move(event,library)||super.dispatchGenericMotionEvent(event);
    }
    @Override public void onBackPressed(){
        if(!library||terminal()){library();return;}
        if(runtime==null || !runtime.ready()){finish();return;}
        input(json("type","button","code","back","down",true));
    }
    @Override protected void onPause(){
        pad.clear();
        if(runtime!=null)runtime.pause(true);
        if(web!=null)web.suspend();
        super.onPause();
    }
    @Override protected void onResume(){
        super.onResume();
        if(terminal())return;
        if(runtime!=null)runtime.pause(false);
        if(web!=null)web.onResume();
    }
    @Override protected void onDestroy(){
        stopped=true;
        devices.unregisterInputDeviceListener(pad);
        clean();
        thread.quitSafely();
        super.onDestroy();
    }
}

package dev.threert.play;

import static dev.threert.play.Support.*;
import android.webkit.WebResourceResponse;
import java.nio.charset.StandardCharsets;
import org.json.*;

/** Development only. Launch the publisher's original in a separate process-backed WebView. */
final class Reference extends WebLayer {
    private volatile byte[] referenceModule;
    private String entryUrl;
    private final JSONArray frames=new JSONArray();
    private final Metrics metrics;
    private static String script(String js){return "<script>"+js.replace("</script","<\\/script")+"</script>";}

    Reference(MainActivity a, JSONObject boot) {
        super(a,boot);
        metrics=new Metrics(a,boot);
        setBackgroundColor(0xff0d1017);
        getSettings().setDomStorageEnabled(true);
    }
    @Override WebResourceResponse intercept(String url){
        if (referenceModule!=null && url.equals(entryUrl))
            return new WebResourceResponse("text/javascript","utf-8",new java.io.ByteArrayInputStream(referenceModule));
        return null;
    }
    @Override void bridge(JSONObject msg)throws JSONException {
        String type=msg.optString("type");
        if(type.equals("frames")||type.equals("result")){
            JSONArray chunk=msg.optJSONArray("rows");
            if(chunk!=null)for(int i=0;i<chunk.length()&&frames.length()<10000;i++)frames.put(chunk.get(i));
            if(type.equals("result")) {
                metrics.backing(msg);
                metrics.activate(msg);
                new Thread(()->metrics.finish(frames,metrics.startup(),msg.optString("backend","WebView"))).start();
            }
        } else if(type.equals("trial")&&msg.optString("phase").equals("active")){
            metrics.activate(msg);
            trace("Reference "+msg);
        } else if(type.equals("drew")){metrics.drew();parent.drew();}
        else if(type.equals("error"))parent.problem(msg.optString("message","Reference failed"));
        else trace( "Reference "+msg.toString().substring(0,Math.min(350,msg.toString().length())));
    }
    void start(){
        if(game.optString("slug").equals("showcase")){loadReference("<html><head></head><body style='margin:0'></body></html>");return;}
        resources.request(json("id",1,"url",boot.optString("url")),(msg,data)->post(()->{
            if(closed)return;
            if(data==null||msg.optInt("status")!=200){ parent.problem("Reference page unavailable · "+msg.optString("error"));return; }
            if(!boot.optBoolean("fixed")){loadReference(new String(data,StandardCharsets.UTF_8));return;}
            // One instrumentation call after construction locks the stock renderer's DPR.
            // Leave all original GPU code, shaders and backend selection untouched.
            JSONObject modules=game.optJSONObject("revision").optJSONObject("modules");
            String owner=null;
            for(java.util.Iterator<String> names=modules.keys();names.hasNext();){
                String path=names.next();
                if(modules.optJSONObject(path).has("referenceOffset")){
                    if(owner!=null){parent.problem("Ambiguous reference renderer");return;}
                    owner=path;
                }
            }
            if(owner==null){parent.problem("Missing reference renderer");return;}
            entryUrl=java.net.URI.create(boot.optString("url")).resolve(owner).toString();
            int offset=modules.optJSONObject(owner).optInt("referenceOffset",-1);
            resources.request(json("id",2,"url",entryUrl),(meta,bytes)->{
                if(bytes==null||meta.optInt("status")!=200){post(()->{if(!closed)parent.problem("Reference module unavailable");});return;}
                String js=new String(bytes,StandardCharsets.UTF_8);
                if(offset<=0||offset>=js.length()||js.charAt(offset)!='}'){
                    post(()->{if(!closed)parent.problem("Invalid reference instrumentation offset");});return;
                }
                referenceModule=(js.substring(0,offset)+";globalThis.__referenceViewport(this);"+js.substring(offset)).getBytes(StandardCharsets.UTF_8);
                post(()->{if(!closed)loadReference(new String(data,StandardCharsets.UTF_8));});
            });
        }));
    }
    private void loadReference(String html) {
        String init="<meta name='viewport' content='width=960,user-scalable=no'>"+script("window.__boot="+boot+";")
            +script(text(parent,"reference.js"))+script(text(parent,"pad.js"))+script("delete window.__boot;");
        String clean=html.replaceAll("(?is)<meta[^>]*name=[\"']?viewport[^>]*>","");
        int at=clean.toLowerCase(java.util.Locale.ROOT).indexOf("<head");
        at=at<0?0:clean.indexOf('>',at)+1;
        clean=clean.substring(0,at)+init+clean.substring(at);
        if(game.optString("slug").equals("showcase"))clean=clean.replace("</body>",script(text(parent,"three-reference.js"))+script(text(parent,"showcase.js"))+"</body>");
        loadDataWithBaseURL(boot.optString("url"),clean,"text/html","utf-8",null);
    }
    @Override void control(JSONObject message){evaluateJavascript("window.__pad?.("+message+")",null);}
    @Override void suspend(){
        if(metrics.interrupt()){
            evaluateJavascript("window.__stopTrial?.()",null);
            parent.interrupted(boot);
        }
        onPause();
    }
}

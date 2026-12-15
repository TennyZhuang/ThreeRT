package dev.threert.play;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.*;
import android.text.StaticLayout;
import android.text.TextPaint;
import android.text.TextUtils;
import android.view.View;
import android.view.animation.AnimationUtils;
import java.util.Locale;
import org.json.JSONObject;

/** Session UI lives outside the guest, so a failed JS or GPU startup can still
 * offer a way back. The drawing grid and palette match the PocketJS library. */
final class SessionNotice extends View {
    private static final int BG=0xff101115, CARD=0xff22252c, LINE=0xff3b3e47;
    private static final int IVORY=0xfff5f4ef, MUTED=0xffbcc1cc, ORANGE=0xffff9145;
    private static final Typeface MEDIUM=Typeface.create("sans-serif-medium",Typeface.NORMAL);
    private static final Typeface BOLD=Typeface.create("sans-serif",Typeface.BOLD);
    private final TextPaint pen=new TextPaint(Paint.ANTI_ALIAS_FLAG | Paint.SUBPIXEL_TEXT_FLAG);
    private final String title, profile, heading;
    private final String[] readings;
    private final boolean loading;
    private String detail;
    // Where the menu is and how to leave, for the input mode in effect (android/INPUT.md).
    private String menuHint="L3 / Back   ·   Menu", leaveHint="L3 / Back   ·   Return to library";
    private boolean touch;

    static SessionNotice loading(Context context,JSONObject session) {
        boolean web="web".equals(session.optString("renderer"));
        String name=web?"Reference":"ThreeRT";
        String mode=session.optBoolean("benchmark")?"Benchmark":"Play";
        String size=session.optInt("resolution")+"p"+(session.optBoolean("adaptive")?" cap":"");
        return new SessionNotice(context,session.optString("title"),mode,name+"   ·   "+size,
            "Starting runtime",true,null);
    }

    static SessionNotice failure(Context context,String title,String message) {
        String cause=clean(message).replaceFirst("^(?:java\\.[a-z.]+\\.\\w+|Error):\\s*","");
        if(cause.isEmpty())cause="The runtime stopped before it could report a reason.";
        if(cause.contains("Digest mismatch")||cause.contains("Missing verified game revision"))
            cause="The game does not match its verified version. Check for a catalog update.";
        else if(cause.contains("File exceeds resource budget"))
            cause="Choose a self-contained JavaScript file up to 16 MiB.";
        return new SessionNotice(context,title,"Session error","Back to the library to try again",cause,false,null);
    }

    static SessionNotice interrupted(Context context,JSONObject session) {
        return new SessionNotice(context,session.optString("title"),"Benchmark interrupted",
            "Start a new run with Y in the library","No complete measurement is available for this run.",false,null);
    }

    static SessionNotice result(Context context,JSONObject session,JSONObject report) {
        int w=report.optInt("backingWidth"),h=report.optInt("backingHeight"),count=report.optInt("count");
        int requested=session.optInt("resolution");
        double fps=report.optDouble("fps"),p95=report.optDouble("p95"),ms=report.optDouble("ms");
        boolean measured=w>0 && h>0, changed=report.optBoolean("changedSize");
        boolean mismatch=session.optBoolean("fixed") && (h!=requested || w!=Math.round(requested*16f/9));
        String state="Benchmark complete";
        if(!valid(fps)||!valid(p95)||!valid(ms)||count<2||!report.optBoolean("active")||ms<session.optInt("duration"))
            state="Incomplete sample";
        else if(!measured)state="Size unavailable";
        else if(changed)state="Size changed";
        else if(mismatch)state="Size mismatch";

        String preset=report.optString("preset",session.optString("preset"));
        if(preset.equals("original"))preset="Detail";
        else if(!preset.isEmpty())preset=preset.substring(0,1).toUpperCase(Locale.ROOT)+preset.substring(1);
        String renderer="web".equals(session.optString("renderer"))?"Reference":"ThreeRT";
        String profile=renderer;
        if(renderer.equals("ThreeRT")){
            if(!preset.isEmpty())profile+="   ·   "+preset;
            if("stock".equals(report.optString("tune")))profile+="   ·   Stock";
        }
        if(!report.optString("backend").isEmpty())profile+="   ·   "+report.optString("backend");
        if(valid(ms))profile+="   ·   "+value(ms/1000)+" s measured";
        String[] data={value(fps),valid(p95)?value(p95)+" ms":"—",count>0?Integer.toString(count):"—",
            measured?w+" × "+h:"—"};
        return new SessionNotice(context,session.optString("title"),state,profile,
            changed?"Last rendered size":"Rendered size",false,data);
    }

    private static boolean valid(double n){return Double.isFinite(n) && n>0;}
    private static String value(double n){return valid(n)?String.format(Locale.ROOT,"%.1f",n):"—";}
    private static String clean(String raw){
        if(raw==null)return "";
        return raw.substring(0,Math.min(raw.length(),320)).replaceAll("\\s+"," ").trim();
    }

    private SessionNotice(Context context,String title,String heading,String profile,String detail,
                          boolean loading,String[] readings) {
        super(context);
        this.title=clean(title);
        this.heading=heading;
        this.profile=profile;
        this.detail=detail;
        this.loading=loading;
        this.readings=readings;
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_YES);
        setAccessibilityLiveRegion(ACCESSIBILITY_LIVE_REGION_POLITE);
        describe();
    }

    boolean terminal(){return !loading;}

    /** In touch mode the hints name the handle or the second screen, and the card's button drops its A. */
    SessionNotice input(boolean touch,boolean docked){
        this.touch=touch;
        if(touch){
            menuHint=docked?"Game menu on the second screen":"Tap the mark at the top right   ·   Menu";
            leaveHint="Tap the card   ·   Return to library";
        }
        invalidate();
        return this;
    }

    void stage(String message){
        if(!loading)return;
        String next=clean(message);
        if(next.startsWith(title+" · "))next=next.substring(title.length()+3);
        if(next.isEmpty()||detail.equals(next))return;
        detail=next;
        describe();
        invalidate();
    }

    private void describe(){
        String body=readings==null?detail:readings[0]+" FPS, P95 "+readings[1]+", "+readings[2]+" frames, "
            +detail+" "+readings[3];
        setContentDescription(heading+". "+title+". "+body+". "+profile+". Back to library.");
    }

    @Override protected void onAttachedToWindow(){
        super.onAttachedToWindow();
        if(ValueAnimator.areAnimatorsEnabled()){
            setAlpha(0f);
            animate().alpha(1f).setDuration(130).start();
        }
    }
    @Override protected void onDetachedFromWindow(){
        animate().cancel();
        super.onDetachedFromWindow();
    }

    private void type(Typeface face,float size,int color) {
        pen.setStyle(Paint.Style.FILL);
        pen.setTextAlign(Paint.Align.LEFT);
        pen.setTypeface(face);
        pen.setTextSize(size);
        pen.setColor(color);
    }
    private void text(Canvas c,String s,float x,float baseline,float width,float size,int color,Typeface face){
        type(face,size,color);
        float measured=pen.measureText(s);
        if(measured>width){
            pen.setTextSize(Math.max(size*.78f,size*width/measured));
            s=TextUtils.ellipsize(s,pen,width,TextUtils.TruncateAt.END).toString();
        }
        c.drawText(s,x,baseline,pen);
    }
    private void box(Canvas c,float x,float y,float w,float h,float r,int color){
        pen.setStyle(Paint.Style.FILL);
        pen.setColor(color);
        c.drawRoundRect(x,y,x+w,y+h,r,r,pen);
    }

    @Override protected void onDraw(Canvas c){
        super.onDraw(c);
        c.drawColor(loading?BG:0x5307090e);
        float scale=Math.min(getWidth()/960f,getHeight()/540f);
        c.save();
        c.translate((getWidth()-960*scale)/2,(getHeight()-540*scale)/2);
        c.scale(scale,scale);
        if(loading)drawLoading(c); else drawCard(c);
        c.restore();
    }

    private void drawLoading(Canvas c){
        // Only this transient view animates. A real frame or visible publisher
        // HUD removes it immediately, and later status messages cannot restore it.
        box(c,72,168,6,108,3,ORANGE);
        text(c,heading.toUpperCase(Locale.ROOT),100,186,760,16,ORANGE,BOLD);
        text(c,title,98,234,790,36,IVORY,BOLD);
        text(c,profile,100,272,760,19,MUTED,MEDIUM);
        boolean animate=ValueAnimator.areAnimatorsEnabled()&&isShown();
        float start=animate?(AnimationUtils.currentAnimationTimeMillis()%1100)*360f/1100:-90;
        pen.setStrokeWidth(3);
        pen.setStyle(Paint.Style.STROKE);
        pen.setStrokeCap(Paint.Cap.ROUND);
        pen.setColor(LINE);
        c.drawCircle(84,462,10,pen);
        pen.setColor(ORANGE);
        c.drawArc(74,452,94,472,start,106,false,pen);
        text(c,detail,108,469,530,18,IVORY,MEDIUM);
        type(MEDIUM,17,MUTED);
        text(c,menuHint,Math.min(718,904-pen.measureText(menuHint)),469,400,17,MUTED,MEDIUM);
        if(animate)postInvalidateDelayed(32);
    }

    private void drawCard(Canvas c){
        // Leave most of the final game frame visible. No GPU readback or live
        // progress observer is needed to hold the result.
        box(c,32,292,896,222,16,LINE);
        box(c,33,293,894,220,15,CARD);
        text(c,title,56,334,574,23,IVORY,BOLD);
        type(MEDIUM,16,ORANGE);
        float label=pen.measureText(heading);
        c.drawText(heading,902-label,332,pen);
        if(readings!=null){
            metric(c,56,"Average FPS",readings[0],ORANGE);
            metric(c,263,"P95 frame time",readings[1],IVORY);
            metric(c,480,"Frames",readings[2],IVORY);
            metric(c,686,detail,readings[3],IVORY);
        } else {
            type(Typeface.DEFAULT,19,IVORY);
            StaticLayout layout=StaticLayout.Builder.obtain(detail,0,detail.length(),pen,840)
                .setMaxLines(3).setEllipsize(TextUtils.TruncateAt.END).setIncludePad(false).build();
            c.save();
            c.translate(56,353);
            layout.draw(c);
            c.restore();
        }
        box(c,56,431,848,1,0,LINE);
        text(c,profile,56,466,640,17,IVORY,MEDIUM);
        text(c,leaveHint,56,490,640,15,MUTED,MEDIUM);
        box(c,740,446,164,54,10,ORANGE);
        if(touch)text(c,"Library",784,480,110,19,BG,BOLD);
        else {
            pen.setColor(BG);
            c.drawCircle(771,473,13,pen);
            text(c,"A",766,478,13,14,ORANGE,BOLD);
            text(c,"Library",798,480,96,19,BG,BOLD);
        }
    }

    private void metric(Canvas c,float x,String name,String value,int color){
        text(c,name,x,372,195,16,MUTED,MEDIUM);
        text(c,value,x,410,198,31,color,BOLD);
    }
}

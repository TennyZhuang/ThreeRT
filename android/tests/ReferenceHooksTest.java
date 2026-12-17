package dev.threert.play;

public class ReferenceHooksTest {
    public static void main(String[] args){
        String js="class A{constructor(){}}class B{constructor(){}}";
        int a=js.indexOf('}'),b=js.indexOf('}',a+2);
        String marker=";globalThis.__threeRTGraph(this);";
        ReferenceHooks hooks=new ReferenceHooks(b);
        hooks.observe(a,a,";guestCode();");
        hooks.observe(a,a+1,marker);
        String base=js.substring(0,b)+";globalThis.__referenceViewport(this);"+js.substring(b);
        if(!hooks.apply(js).equals(base))throw new AssertionError("baseline");
        hooks.observe(a,a,marker);
        String expected=base.substring(0,a)+";globalThis.__portable.graph(this);"+base.substring(a);
        if(!hooks.apply(js).equals(expected))throw new AssertionError("graph");
        try{hooks.observe(b,b,marker);throw new AssertionError("collision");}
        catch(IllegalArgumentException expectedFailure){}
        for(int at:new int[]{-1,1,js.length()}){
            try{new ReferenceHooks(at).apply(js);throw new AssertionError("offset");}
            catch(IllegalArgumentException expectedFailure){}
        }
    }
}

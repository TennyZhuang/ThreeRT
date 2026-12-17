package dev.threert.play;

import java.util.TreeMap;

/** Development WebView uses only verified constructor offsets. Never execute plan edits. */
final class ReferenceHooks {
    private final TreeMap<Integer,String> hooks=new TreeMap<>();
    ReferenceHooks(int offset){
        hooks.put(offset,";globalThis.__referenceViewport(this);");
    }
    void observe(int start,int end,String edit){
        if(start!=end||!";globalThis.__threeRTGraph(this);".equals(edit))return;
        if(hooks.putIfAbsent(start,";globalThis.__portable.graph(this);")!=null)
            throw new IllegalArgumentException("Ambiguous constructor offset");
    }
    String apply(String code){
        StringBuilder out=new StringBuilder(code);
        for(int at:hooks.descendingKeySet()){
            if(at<1||at>=code.length()||code.charAt(at)!='}')throw new IllegalArgumentException("Invalid constructor offset");
            out.insert(at,hooks.get(at));
        }
        return out.toString();
    }
}

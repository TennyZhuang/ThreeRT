package dev.threert.play;

import org.json.JSONObject;

final class Development {
    static final boolean ENABLED=true;
    static WebLayer reference(MainActivity a,JSONObject boot){
        Reference layer=new Reference(a,boot);
        layer.start();
        return layer;
    }
}

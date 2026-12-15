package dev.threert.play;

import org.json.JSONObject;

// Release builds do not compile the browser reference or its instrumentation.
final class Development {
    static final boolean ENABLED=false;
    static WebLayer reference(MainActivity a,JSONObject boot){
        throw new UnsupportedOperationException("Development benchmark unavailable");
    }
}

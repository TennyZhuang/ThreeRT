package dev.threert.play;

import java.io.File;
import java.net.URI;
import java.util.*;
import java.util.function.Consumer;
import org.json.JSONObject;
import static dev.threert.play.Support.*;

/** Bridge for the public, version-scoped resource client. */
final class Resources {
    interface Reply { void complete(JSONObject info, byte[] body); }
    private final ResourceClient client;

    Resources(File cacheDir,JSONObject game) {
        URI base=URI.create(game.optString("playUrl","https://threert.invalid/index.html")).resolve(".");
        Map<String,String> pins=new HashMap<>();
        JSONObject revision=game.optJSONObject("revision");
        JSONObject modules=revision==null ? null : revision.optJSONObject("modules");
        // The document can vary by region. Pin every executable module including
        // lazy chunks, independent of URL fragments and query parameters.
        if (modules!=null) {
            Iterator<String> names=modules.keys();
            while (names.hasNext()) {
                String path=names.next();
                pins.put(base.resolve(path).getPath(),modules.optJSONObject(path).optString("sha256"));
            }
        }
        JSONObject metadata=revision==null?null:revision.optJSONObject("metadata");
        if(metadata!=null){
            for(Iterator<String> it=metadata.keys();it.hasNext();){
                String name=it.next();
                URI path=base.resolve(name);
                if(path.toString().startsWith(base.toString()) && name.endsWith(".json"))
                    pins.put(path.getPath(),metadata.optString(name));
            }
        }
        client=new ResourceClient(cacheDir,base,pins);
        // Existing installations may already have a fresh copy under the
        // platform HTTP cache. Its cache-only path never populates the old
        // cache with new requests or falls through to a network download.
        if (android.net.http.HttpResponseCache.getInstalled()!=null)
            client.setPlatformCache(uri->(javax.net.ssl.HttpsURLConnection)uri.toURL().openConnection());
        if (verbose) client.setDiagnostic(Support::trace);
    }
    boolean allowed(URI u) { return client.allowed(u); }
    void setProgress(Consumer<String> sink) { client.setProgress(sink); }
    void setFailure(Consumer<String> sink) { client.setFailure(sink); }
    void request(JSONObject message,Reply reply) {
        int id=message.optInt("id");
        String url=message.optString("url");
        client.request(id,message.optString("method","GET"),url,(status,mime,data,error)->{
            if (error!=null) {
                trace("Resource "+id+" "+error);
                reply.complete(json("type","net","id",id,"error",error),null);
            } else {
                reply.complete(json("type","net","id",id,"url",url,"status",status,"mime",mime),data);
            }
        });
    }
    void abort(int id) { client.abort(id); }
    void close() { client.close(); }
}

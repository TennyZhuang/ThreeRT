package dev.threert.play;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import java.util.zip.GZIPOutputStream;

/**
 * Standalone JDK test. All transport is in memory. Run with ./android/app/test/resources.sh.
 */
public final class ResourceClientTest {
    static final URI ROOT=URI.create("https://scene.invalid/landing-assets/3d-games/sample/v1/");
    static final String JS="assets/main.js", MODEL="models/test.glb";
    static final byte[] SOURCE="const example=1;".getBytes(StandardCharsets.UTF_8);
    static final String PIN=ResourceCache.digest(SOURCE);
    static int checks;
    static void check(boolean ok) {
        if (!ok) throw new AssertionError("Check "+checks+" failed");
        checks++;
    }
    static class Fake extends HttpURLConnection {
        final byte[] body;
        final Map<String,List<String>> headers=new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
        final int code;
        volatile boolean disconnected;
        Fake(int status,byte[] body) throws Exception {
            super(ROOT.toURL());
            this.body=body;
            code=status;
            header("Content-Type","application/octet-stream");
            header("Content-Length",String.valueOf(body.length));
        }
        Fake header(String k,String v){ headers.put(k,Collections.singletonList(v)); return this; }
        Fake address(String path) throws Exception { this.url=ROOT.resolve(path).toURL(); return this; }
        Fake cacheable() {return header("Cache-Control","public, max-age=31536000, immutable")
                .header("Vary","Origin").header("Set-Cookie","must-never-be-saved");}
        @Override public int getResponseCode() throws IOException { return code; }
        @Override public String getHeaderField(String name) {
            List<String> found=headers.get(name); return found==null?null:found.get(0);
        }
        @Override public Map<String,List<String>> getHeaderFields() { return headers; }
        @Override public InputStream getInputStream() { return new ByteArrayInputStream(body); }
        @Override public InputStream getErrorStream() { return getInputStream(); }
        @Override public void disconnect() { disconnected=true; }
        @Override public boolean usingProxy() { return false; }
        @Override public void connect() {}
    }
    static final class Wire implements ResourceClient.Open {
        final Queue<Fake> queue=new ConcurrentLinkedQueue<>();
        final AtomicInteger requests=new AtomicInteger();
        @Override public HttpURLConnection connect(URI u) throws IOException {
            requests.incrementAndGet();
            Fake result=queue.poll();
            if (result==null) throw new ProtocolException("Unexpected request");
            return result;
        }
    }
    static ResourceClient client(File dir,Wire wire) {
        return new ResourceClient(dir,ROOT,Collections.singletonMap(ROOT.resolve(JS).getPath(),PIN),wire);
    }
    static final class Result {
        final int status; final byte[] body; final String error;
        Result(int status,byte[] body,String error) { this.status=status;this.body=body;this.error=error; }
    }
    static CompletableFuture<Result> async(ResourceClient c,int id,String method,String path) {
        CompletableFuture<Result> result=new CompletableFuture<>();
        c.request(id,method,ROOT.resolve(path).toString(),(s,m,b,e)->result.complete(new Result(s,b,e)));
        return result;
    }
    static Result fetch(ResourceClient c,String method,String path) throws Exception {
        return async(c,1,method,path).get(6,TimeUnit.SECONDS);
    }
    static void policy() throws Exception {
        long t=1_700_000_000_000L;
        Fake ok=new Fake(200,SOURCE).cacheable().header("Age","80").header("Cache-Control","public,max-age=100");
        ResourceCache.Entry value=ResourceCache.policy(ok,null,SOURCE,PIN,"js",t-1000,t);
        check(value!=null && value.fresh(t+18999) && !value.fresh(t+19000));
        for (String bad:List.of("private,max-age=3600","no-store,public,max-age=300","max-age=2,max-age=6",
                "max-age=invalid","no-cache,public,max-age=300","public,immutable")) {
            Fake f=new Fake(200,SOURCE).header("Cache-Control",bad);
            check(ResourceCache.policy(f,null,SOURCE,PIN,"js",t,t)==null);
        }
        for (String bad:List.of("Accept-Language","Authorization","*","Cookie","Origin,X-User")) {
            Fake f=new Fake(200,SOURCE).cacheable().header("Vary",bad);
            check(ResourceCache.policy(f,null,SOURCE,PIN,"js",t,t)==null);
        }
        Fake auth=new Fake(200,SOURCE).cacheable().header("Authorization","placeholder");
        check(ResourceCache.policy(auth,null,SOURCE,PIN,"js",t,t)==null);
        Fake personalized=new Fake(200,SOURCE).header("Cache-Control","max-age=300").header("Set-Cookie","placeholder");
        check(ResourceCache.policy(personalized,null,SOURCE,PIN,"js",t,t)==null);
        Fake longLife=new Fake(200,SOURCE).cacheable();
        check(ResourceCache.policy(longLife,null,SOURCE,PIN,"js",t,t).expires==t+14*ResourceCache.DAY);
    }
    static void persisted(File dir) throws Exception {
        Wire wire=new Wire();
        ByteArrayOutputStream buffer=new ByteArrayOutputStream();
        try (GZIPOutputStream gzip=new GZIPOutputStream(buffer)) { gzip.write(SOURCE); }
        Fake script=new Fake(200,buffer.toByteArray()).cacheable().header("Content-Encoding","gzip");
        wire.queue.add(script);
        try (ResourceClient c=client(dir,wire)) {
            check(Arrays.equals(fetch(c,"GET",JS).body,SOURCE));
            check(!script.getUseCaches() && !script.getInstanceFollowRedirects());
            check(script.getRequestProperty("Authorization")==null && script.getRequestProperty("Cookie")==null);
        }
        File[] entries=new File(dir,"public-resources-v1").listFiles();
        check(entries!=null && entries.length==1);
        byte[] file=Files.readAllBytes(entries[0].toPath());
        String binary=new String(file,StandardCharsets.ISO_8859_1);
        check(!binary.contains("must-never-be-saved") && !binary.contains(ROOT.getHost()));
        try (ResourceClient c=client(dir,wire)) {
            check(Arrays.equals(fetch(c,"GET",JS).body,SOURCE));
            check(wire.requests.get()==1);
            Fake head=new Fake(200,SOURCE);
            wire.queue.add(head);
            Result r=fetch(c,"HEAD",JS);
            check(r.status==200 && r.body.length==0 && "HEAD".equals(head.getRequestMethod()));
            file[file.length-1]^=1;
            Files.write(entries[0].toPath(),file);
            wire.queue.add(new Fake(200,SOURCE).cacheable());
            check(Arrays.equals(fetch(c,"GET",JS).body,SOURCE));
            check(wire.requests.get()==3);
            wire.queue.add(new Fake(200,new byte[1]).cacheable());
            check(fetch(c,"GET",JS+"?version=2").error.contains("digest"));
            check(wire.requests.get()==4);
        }
    }
    static void revalidation(File dir) throws Exception {
        Wire wire=new Wire();
        String etag="W/\"unchanged\"";
        Fake first=new Fake(200,SOURCE).header("ETag",etag).header("Cache-Control","public,no-cache");
        Fake next=new Fake(304,new byte[0]).header("ETag","\"unchanged\"").header("Cache-Control","max-age=600");
        wire.queue.add(first); wire.queue.add(next);
        try (ResourceClient c=client(dir,wire)) {
            check(fetch(c,"GET",MODEL).status==200);
            check(Arrays.equals(fetch(c,"GET",MODEL).body,SOURCE));
            check(etag.equals(next.getRequestProperty("If-None-Match")));
            check(fetch(c,"GET",MODEL).status==200 && wire.requests.get()==2);
            String changed="changed.glb";
            wire.queue.add(new Fake(200,SOURCE).header("ETag",etag).header("Cache-Control","max-age=0"));
            wire.queue.add(new Fake(304,new byte[0]).header("ETag","\"different\""));
            Fake replacement=new Fake(200,new byte[]{7}).header("Cache-Control","no-store");
            wire.queue.add(replacement);
            check(fetch(c,"GET",changed).status==200);
            check(fetch(c,"GET",changed).body[0]==7 && replacement.getRequestProperty("If-None-Match")==null);
            wire.queue.add(new Fake(200,new byte[]{9}).cacheable());
            check(fetch(c,"GET",changed).body[0]==9);
        }
    }

    static Fake fresh(Fake response) {
        return response.cacheable().header("Date",DateTimeFormatter.RFC_1123_DATE_TIME.format(
                ZonedDateTime.now(ZoneOffset.UTC).minusMinutes(3)));
    }

    static void migration(File dir) throws Exception {
        Wire legacy=new Wire(),wire=new Wire();
        List<String> log=new CopyOnWriteArrayList<>();
        ByteArrayOutputStream buffer=new ByteArrayOutputStream();
        try (GZIPOutputStream gzip=new GZIPOutputStream(buffer)) { gzip.write(SOURCE); }
        Fake script=fresh(new Fake(200,buffer.toByteArray())).header("Content-Encoding","gzip");
        legacy.queue.add(script);
        try (ResourceClient c=client(dir,wire)) {
            c.setPlatformCache(legacy);
            c.setDiagnostic(log::add);
            check(Arrays.equals(fetch(c,"GET",JS).body,SOURCE));
            check(script.getUseCaches() && "only-if-cached".equals(script.getRequestProperty("Cache-Control")));
            check("gzip".equals(script.getRequestProperty("Accept-Encoding")) && !script.getInstanceFollowRedirects());
            check(wire.requests.get()==0 && legacy.requests.get()==1);
            check(log.stream().anyMatch(s->s.contains("cache=migrated") && s.contains("kind=module") && s.contains("try=0")));
        }
        try (ResourceClient c=client(dir,wire)) {
            c.setPlatformCache(legacy);
            c.setDiagnostic(log::add);
            check(Arrays.equals(fetch(c,"GET",JS).body,SOURCE));
            check(wire.requests.get()==0 && legacy.requests.get()==1);
            check(log.stream().anyMatch(s->s.contains("cache=disk-hit")));
            int n=0;
            // Unsupported, stale, private and malformed entries never satisfy
            // a request. No credentials or cache-only headers reach the wire.
            for (Fake miss: List.of(new Fake(504,new byte[0]),
                    fresh(new Fake(200,SOURCE)).header("Cache-Control","public,max-age=60"),
                    fresh(new Fake(200,SOURCE)).header("Cache-Control","public,no-store"),
                    fresh(new Fake(200,SOURCE)).header("Cache-Control","private,max-age=86400"),
                    fresh(new Fake(200,SOURCE)).header("Content-Encoding","gzip"),
                    fresh(new Fake(200,SOURCE)).header("Vary","Cookie"),
                    fresh(new Fake(200,SOURCE)).header("Date","invalid"))) {
                legacy.queue.add(miss);
                Fake normal=new Fake(200,new byte[]{9});
                wire.queue.add(normal);
                check(fetch(c,"GET","private-name-"+n+".glb").body[0]==9);
                check(!normal.getUseCaches() && normal.getRequestProperty("Cache-Control")==null);
                check(legacy.requests.get()==2+n && wire.requests.get()==1+n++);
            }
            int before=legacy.requests.get();
            wire.queue.add(new Fake(200,SOURCE));
            wire.queue.add(new Fake(200,SOURCE));
            check(fetch(c,"HEAD","never.glb").body.length==0);
            check(fetch(c,"GET","never.glb?opaque=sample").body.length==SOURCE.length);
            check(legacy.requests.get()==before);
        }
        try (ResourceClient c=client(new File(dir,"invalid-pin"),wire)) {
            c.setPlatformCache(legacy);
            c.setDiagnostic(log::add);
            legacy.queue.add(fresh(new Fake(200,new byte[]{0,1,2})));
            wire.queue.add(new Fake(200,SOURCE).cacheable());
            check(Arrays.equals(fetch(c,"GET",JS).body,SOURCE));
            check(log.stream().anyMatch(s->s.contains("cache=platform-mismatch") && s.contains("stage=connect")));
            check(log.stream().anyMatch(s->s.contains("cache=stored") && s.contains("stage=store")));
        }
        check(log.stream().noneMatch(s->s.contains("sample") || s.contains("scene.invalid") ||
            s.contains("private-name") || s.contains("must-never") || s.contains(PIN) || s.contains("assets")));
    }

    static void modelVersions(File dir) throws Exception {
        final String one=MODEL+"?v=0123456789ab",two=MODEL+"?v=0123456789ac";
        ResourceCache cache=new ResourceCache(dir);
        String key=cache.key(ROOT.resolve(one).toString(),null);
        check(key!=null && !key.equals(cache.key(ROOT.resolve(two).toString(),null)));
        check(!key.equals(cache.key(ROOT.resolve(MODEL).toString(),null)));
        check(cache.key(ROOT.resolve(one).toString(),PIN)==null);
        for (String ignored:List.of(JS+"?v=0123456789ab","x.json?v=1730999292374",MODEL+"?v=1730999292374",
                one+"&v=0123456789ac",one+"&s=test",one+"#part",MODEL+"?var=0123456789ab",
                MODEL+"?v=%30abcdefghi",MODEL+"?v=01_3456789ab"))
            check(cache.key(ROOT.resolve(ignored).toString(),null)==null);
        Wire legacy=new Wire(),wire=new Wire();
        legacy.queue.add(fresh(new Fake(200,new byte[]{1})).address(one));
        // A cacheable response without explicit public permission is not
        // eligible when the resource URI has a query component.
        legacy.queue.add(new Fake(504,new byte[0]).address(two));
        legacy.queue.add(new Fake(504,new byte[0]).address(two));
        wire.queue.add(new Fake(200,new byte[]{2}).address(two).header("Cache-Control","max-age=3600"));
        wire.queue.add(new Fake(200,new byte[]{3}).address(two).cacheable());
        try (ResourceClient c=client(dir,wire)) {
            c.setPlatformCache(legacy);
            check(fetch(c,"GET",one).body[0]==1);
            check(fetch(c,"GET",two).body[0]==2);
            check(fetch(c,"GET",two).body[0]==3);
            check(legacy.requests.get()==3 && wire.requests.get()==2);
        }
        try (ResourceClient c=client(dir,wire)) {
            c.setPlatformCache(legacy);
            check(fetch(c,"GET",one).body[0]==1);
            check(fetch(c,"GET",two).body[0]==3);
            check(legacy.requests.get()==3 && wire.requests.get()==2);
        }
    }

    static void timestampedJson(File dir) throws Exception {
        final String path="assets.json",first=path+"?v=1797012345678",next=path+"?v=1797012345679";
        final String url=ROOT.resolve(first).toString();
        ResourceCache cache=new ResourceCache(dir);
        String key=cache.key(url,PIN);
        check(key!=null && key.equals(cache.key(ROOT.resolve(next).toString(),PIN)));
        check(!key.equals(cache.key(url,ResourceCache.digest(new byte[]{1}))));
        for(String alternative:List.of(first+"&lang=en",first+"#field",path+"?v=1797",JS+"?v=1797012345678"))
            check(cache.key(ROOT.resolve(alternative).toString(),PIN)==null);
        check(cache.key(url,null)==null && cache.key(url,"bad-digest")==null);
        Map<String,String> metadata=Map.of(ROOT.resolve(path).getPath(),PIN);
        Wire wire=new Wire();
        wire.queue.add(new Fake(200,SOURCE).address(first).header("Cache-Control","public, max-age=60"));
        wire.queue.add(new Fake(200,new byte[]{2}).address(next).cacheable());
        wire.queue.add(new Fake(200,SOURCE).address(first).cacheable());
        try(ResourceClient c=new ResourceClient(dir,ROOT,metadata,wire)){
            check(Arrays.equals(fetch(c,"GET",first).body,SOURCE));
            check(fetch(c,"GET",next).error.contains("digest mismatch"));
            check(Arrays.equals(fetch(c,"GET",first).body,SOURCE));
            check(wire.requests.get()==3);
        }
        try(ResourceClient c=new ResourceClient(dir,ROOT,metadata,wire)){
            check(Arrays.equals(fetch(c,"GET",next).body,SOURCE));
            check(wire.requests.get()==3);
        }
    }

    static void retries(File dir) throws Exception {
        Wire wire=new Wire();
        wire.queue.add(new Fake(500,new byte[0]));
        wire.queue.add(new Fake(200,SOURCE){
            @Override public int getResponseCode() throws IOException { throw new SocketTimeoutException(); }
        });
        wire.queue.add(new Fake(200,SOURCE));
        try (ResourceClient c=client(dir,wire)) {
            List<String> progress=new CopyOnWriteArrayList<>();
            List<String> diagnostics=new CopyOnWriteArrayList<>();
            CompletableFuture<String> failure=new CompletableFuture<>();
            c.setProgress(progress::add);
            c.setDiagnostic(diagnostics::add);
            c.setFailure(failure::complete);
            check(fetch(c,"GET","retry.glb").status==200);
            check(!progress.isEmpty() && !failure.isDone());
            check(wire.requests.get()==3);
            check(diagnostics.stream().anyMatch(s->s.contains("try=2 stage=headers") && s.contains("outcome=timeout")));
            wire.queue.add(new Fake(200,new byte[1]).header("Content-Length","2"));
            wire.queue.add(new Fake(200,new byte[]{1,2}));
            check(fetch(c,"GET","short.glb").body.length==2);
            check(diagnostics.stream().anyMatch(s->s.contains("stage=body") && s.contains("outcome=truncated")));
            wire.queue.add(new Fake(503,new byte[0]).header("Retry-After","120"));
            check(fetch(c,"GET","final.glb").status==503);
            check(failure.get(2,TimeUnit.SECONDS).contains("503"));
            wire.queue.add(new Fake(302,new byte[0]).header("Location","https://elsewhere.invalid/"));
            check(fetch(c,"GET","redirect.bin").error!=null);
            check(fetch(c,"GET","https://elsewhere.invalid/out").error!=null);
            check(fetch(c,"POST","post.bin").error!=null);
            check(!c.allowed(ROOT.resolve("%2e%2E/x")));
            check(!c.allowed(ROOT.resolve("%2fetc")));
            check(!c.allowed(ROOT.resolve("../../other")));
            check(!c.allowed(URI.create("https://cdn.meshy.ai:443/landing-assets/asset.png")));
            check(c.allowed(URI.create("https://cdn.meshy.ai/landing-assets/asset.png")));
            check(wire.requests.get()==7);
        }
    }
    static final class Blocking extends Fake {
        final CountDownLatch entered=new CountDownLatch(1),release=new CountDownLatch(1);
        Blocking() throws Exception { super(200,SOURCE); }
        @Override public int getResponseCode() throws IOException {
            entered.countDown();
            try {
                if (!release.await(4,TimeUnit.SECONDS)) throw new SocketTimeoutException();
            } catch (InterruptedException stop) { throw new InterruptedIOException(); }
            return code;
        }
        @Override public void disconnect(){ super.disconnect(); release.countDown(); }
    }
    static void cancellation(File dir) throws Exception {
        Wire wire=new Wire();
        try (ResourceClient c=client(dir,wire)) {
            Blocking old=new Blocking(); wire.queue.add(old);
            CompletableFuture<Result> oldReply=async(c,1,"GET","pending.bin");
            check(old.entered.await(2,TimeUnit.SECONDS));
            wire.queue.add(new Fake(200,new byte[]{6}));
            check(async(c,1,"GET","replacement.bin").get(2,TimeUnit.SECONDS).body[0]==6);
            check(old.release.await(2,TimeUnit.SECONDS) && !oldReply.isDone());
            Blocking shared=new Blocking(); shared.cacheable(); wire.queue.add(shared);
            CompletableFuture<Result> one=async(c,7,"GET","shared.bin");
            check(shared.entered.await(2,TimeUnit.SECONDS));
            CompletableFuture<Result> two=async(c,8,"GET","shared.bin");
            shared.release.countDown();
            check(one.get(2,TimeUnit.SECONDS).status==200 && two.get(2,TimeUnit.SECONDS).status==200);
            check(wire.requests.get()==3);
            List<CompletableFuture<Result>> blocked=new ArrayList<>();
            for (int i=0;i<6;i++) {
                Blocking wait=new Blocking(); wire.queue.add(wait);
                blocked.add(async(c,20+i,"GET","queued-"+i+".bin"));
                check(wait.entered.await(2,TimeUnit.SECONDS));
            }
            CompletableFuture<Result> queued=async(c,99,"GET","cancelled.bin");
            c.abort(99);
            c.abort(20);
            c.close();
            Thread.sleep(80);
            check(!queued.isDone() && blocked.stream().noneMatch(CompletableFuture::isDone));
            check(wire.requests.get()==9);
            check(!async(c,11,"GET",MODEL).isDone());
        }
    }
    static void eviction(File dir) throws Exception {
        ResourceCache cache=new ResourceCache(dir,1024);
        long now=System.currentTimeMillis();
        byte[] data=new byte[450];
        ResourceCache.Entry item=ResourceCache.policy(new Fake(200,data).cacheable(),null,data,ResourceCache.digest(data),"bin",now,now);
        for (int i=0;i<5;i++) cache.put(cache.key("https://scene.invalid/"+i,null),item);
        File[] files=new File(dir,"public-resources-v1").listFiles();
        check(files!=null && files.length==1 && files[0].length()<=1024);
    }
    public static void main(String[] args) throws Exception {
        File dir=new File(args[0]);
        policy();
        persisted(dir);
        migration(new File(dir,"migration"));
        modelVersions(new File(dir,"versions"));
        timestampedJson(new File(dir,"metadata"));
        revalidation(dir);
        retries(dir);
        cancellation(dir);
        eviction(dir);
        System.out.println("Resource client passed "+checks+" checks");
    }
}

package dev.threert.play;

import java.io.*;
import java.net.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Consumer;
import java.util.zip.GZIPInputStream;
import javax.net.ssl.*;

/** One public, anonymous version directory. No credentials, redirects or guest-defined headers. */
final class ResourceClient implements AutoCloseable {
    static final String AGENT="ThreeRT/0.1 (Android; arm64)";
    static final int MAX_BYTES=96<<20;
    private static final int ATTEMPTS=3;
    private static final ExecutorService DISCONNECT=Executors.newFixedThreadPool(2, r->{
        Thread t=new Thread(r,"ThreeRT abort"); t.setDaemon(true); return t;
    });

    interface Open { HttpURLConnection connect(URI url) throws IOException; }
    interface Complete { void accept(int status,String mime,byte[] body,String error); }
    private static final class Failure extends IOException {
        Failure(String message) { super(message); }
    }
    private final URI base;
    private final Map<String,String> pins;
    private final ResourceCache cache;
    private final Open network;
    private final ExecutorService pool=Executors.newFixedThreadPool(6);
    private final ScheduledThreadPoolExecutor timer=new ScheduledThreadPoolExecutor(1);
    private final ConcurrentMap<Integer,Job> jobs=new ConcurrentHashMap<>();
    private final ConcurrentMap<String,ReentrantLock> locks=new ConcurrentHashMap<>();
    private final AtomicInteger completed=new AtomicInteger(), hits=new AtomicInteger(), retries=new AtomicInteger();
    private final AtomicInteger logs=new AtomicInteger();
    private final AtomicLong received=new AtomicLong(), lastUpdate=new AtomicLong();
    private volatile boolean closed;
    private volatile Consumer<String> progress, failure, diagnostic;
    private volatile Open platform;
    private ScheduledFuture<?> pulse;

    private static volatile int usbProxyState = 0; // 0=unknown, 1=active on 127.0.0.1:7890, -1=absent
    private static HttpsURLConnection openHttps(URI uri) throws IOException {
        if (usbProxyState == 0) {
            try (Socket s = new Socket()) {
                s.connect(new InetSocketAddress("127.0.0.1", 7890), 200);
                usbProxyState = 1;
            } catch (IOException ignored) {
                usbProxyState = -1;
            }
        }
        if (usbProxyState == 1) {
            Proxy proxy = new Proxy(Proxy.Type.HTTP, new InetSocketAddress("127.0.0.1", 7890));
            return (HttpsURLConnection) uri.toURL().openConnection(proxy);
        }
        return (HttpsURLConnection) uri.toURL().openConnection();
    }

    ResourceClient(File root, URI base, Map<String,String> pins) {
        this(root,base,pins,ResourceClient::openHttps);
    }
    ResourceClient(File root, URI base, Map<String,String> pins,Open network) {
        this.base=base;
        this.pins=new HashMap<>(pins);
        this.network=network;
        timer.setRemoveOnCancelPolicy(true);
        cache=new ResourceCache(root);
    }

    boolean allowed(URI uri) {
        if (!"https".equals(uri.getScheme()) || uri.getRawUserInfo()!=null ||
            uri.getPort()!=-1 || uri.getHost()==null || uri.getRawPath()==null) return false;
        if (uri.getRawPath().matches("(?i).*(%2e|%2f|%5c|\\\\).*")) return false;
        if ("threert.invalid".equals(base.getHost())) return false;
        String path=uri.normalize().getPath();
        if (base.getHost().equals(uri.getHost())) return path.startsWith(base.getPath()) ||
            path.startsWith("/landing-assets/3d-games/_site/");
        return "cdn.meshy.ai".equals(uri.getHost()) && path.startsWith("/landing-assets/");
    }

    synchronized void setProgress(Consumer<String> sink) {
        progress=sink;
        if (!closed && sink!=null && pulse==null)
            pulse=timer.scheduleWithFixedDelay(()->{if(!jobs.isEmpty()) report(false);},2,2,TimeUnit.SECONDS);
    }
    void setFailure(Consumer<String> sink) { failure=sink; }
    void setDiagnostic(Consumer<String> sink) { diagnostic=sink; }
    void setPlatformCache(Open open) { platform=open; }

    private void report(boolean major) {
        Consumer<String> sink=progress;
        if (closed || sink==null) return;
        long now=System.nanoTime(), then=lastUpdate.get();
        if (then!=0 && now-then<(major?500_000_000L:1_800_000_000L)) return;
        if (!lastUpdate.compareAndSet(then,now)) return;
        int done=completed.get(), pending=jobs.size(), cached=hits.get(), retry=retries.get();
        String bytes=String.format(Locale.ROOT,"%.1f MB",received.get()/1048576.0);
        String msg="Loading assets · "+done+" of "+(done+pending)+" · "+bytes;
        if (cached>0) msg+=" · "+cached+" cached";
        if (retry>0) msg+=" · "+retry+(retry==1?" retry":" retries");
        if (!closed) {
            try { sink.accept(msg); }
            catch (RuntimeException ignored) { /* A HUD observer cannot fail a transfer. */ }
        }
    }

    synchronized void request(int id,String method,String url,Complete complete) {
        if (closed) return;
        Job job=new Job(id,method,url,complete);
        Job prior=jobs.put(id,job);
        if (prior!=null) prior.cancel();
        pool.execute(job.future);
    }
    void abort(int id) {
        Job job=jobs.remove(id);
        if (job!=null) job.cancel();
    }
    @Override public synchronized void close() {
        if (closed) return;
        closed=true;
        for (Job job:jobs.values()) job.cancel();
        jobs.clear();
        timer.shutdownNow();
        pool.shutdownNow();
        progress=null;
        failure=null;
        diagnostic=null;
    }

    private final class Job implements Runnable {
        final int id;
        final String method,url;
        final Complete callback;
        final FutureTask<Void> future;
        final AtomicReference<HttpURLConnection> current=new AtomicReference<>();
        final long started=System.nanoTime();
        volatile boolean critical;
        volatile int tries;
        volatile long bytesRead;
        volatile String kind="other", stage="queue", storage="none";
        Job(int id,String method,String url,Complete callback) {
            this.id=id; this.method=method; this.url=url; this.callback=callback;
            future=new FutureTask<>(this,null);
        }
        void cancel() {
            future.cancel(true);
            HttpURLConnection http=current.getAndSet(null);
            // disconnect can block behind a socket read. Never do this on the UI or game owner.
            if (http!=null) DISCONNECT.execute(http::disconnect);
        }
        void check() throws InterruptedException {
            if (closed || Thread.currentThread().isInterrupted() || jobs.get(id)!=this) throw new InterruptedException();
        }
        // Only counters and locally defined categories. Never emit a path,
        // host, pin, header, payload, exception message or request argument.
        void log(String result,boolean important) {
            Consumer<String> sink=diagnostic;
            if (closed || sink==null || (!important && logs.get()>=20) || logs.getAndIncrement()>=80) return;
            long ms=TimeUnit.NANOSECONDS.toMillis(System.nanoTime()-started);
            try {
                sink.accept("Fetch id="+id+" kind="+kind+" try="+tries+" stage="+stage+
                    " cache="+storage+" ms="+ms+" bytes="+bytesRead+" outcome="+result);
            } catch (RuntimeException ignored) {}
        }
        @Override public void run() {
            // A socket read timeout applies to each read, not the entire body.
            // Even a slow trickle must eventually release the loading screen.
            ScheduledFuture<?> deadline;
            try {
                deadline=timer.schedule(()->finish(new Response("Download timed out"),true),55,TimeUnit.SECONDS);
            } catch (RejectedExecutionException closing) { return; }
            try { transfer(); }
            finally { deadline.cancel(false); }
        }
        void transfer() {
            Response result;
            try {
                check();
                report(completed.get()==0);
                URI uri=URI.create(url).normalize();
                if (!allowed(uri) || !("GET".equals(method)||"HEAD".equals(method)))
                    throw new Failure("Blocked resource origin or method");
                String pin=base.getHost().equals(uri.getHost()) ? pins.get(uri.getPath()) : null;
                boolean get="GET".equals(method);
                boolean metadata=pin!=null && uri.getPath().endsWith(".json");
                if(metadata && (uri.getRawQuery()==null||!uri.getRawQuery().matches("v=[0-9]{13}")))pin=null;
                critical=get && (pin!=null&&!metadata || uri.getPath().matches("(?i).*\\.(html|glb|gltf|wasm)$"));
                kind=!get?"head":metadata?"metadata":pin!=null?"module":uri.getPath().endsWith(".html")?"document":critical?"model":"asset";
                boolean anonymous=CookieHandler.getDefault()==null;
                String key=get && anonymous ? cache.key(uri.toString(),pin) : null;
                storage=key!=null?"lookup":!anonymous?"cookie-handler":"bypass";
                stage="lock";
                // Two consumers requesting the same immutable asset share a verified
                // disk hit. A cancelled first request never cancels the next one.
                ReentrantLock lock=key==null?null:locks.computeIfAbsent(key,k->new ReentrantLock());
                if (lock!=null) lock.lockInterruptibly();
                try { result=read(uri,key,pin,get); }
                finally { if (lock!=null) lock.unlock(); }
            } catch (InterruptedException cancelled) {
                return;
            } catch (Exception ex) {
                String reason=ex instanceof Failure ? ex.getMessage() :
                    ex instanceof SocketTimeoutException ? "Download timed out" : "Download failed ("+ex.getClass().getSimpleName()+")";
                result=new Response(reason);
            }
            finish(result,false);
        }
        void finish(Response result,boolean timedOut) {
            if (!jobs.remove(id,this) || closed) return;
            if (timedOut) cancel();
            log(timedOut?"deadline":result.error!=null?"failed":"http-"+result.status,timedOut || result.error!=null);
            completed.incrementAndGet();
            report(jobs.isEmpty() || result.error!=null);
            if (closed) return;
            callback.accept(result.status,result.mime,result.body,result.error);
            Consumer<String> sink=failure;
            if (!closed && critical && sink!=null && (result.error!=null || result.status!=200))
                sink.accept("Required game asset unavailable · "+(result.error==null?"HTTP "+result.status:result.error));
        }

        Response read(URI uri,String key,String pin,boolean get) throws IOException,InterruptedException {
            check();
            stage="disk";
            long now=System.currentTimeMillis();
            ResourceCache.Entry prior=cache.get(key,pin,now);
            check();
            if (prior!=null && prior.fresh(now)) {
                storage="disk-hit";
                return cached(prior);
            }
            if (key!=null) storage=prior==null?"miss":"stale";
            if (prior==null && key!=null && platform!=null) {
                Response migrated=migrate(uri,key,pin);
                if (migrated!=null) return migrated;
            }
            // A validator belongs to a specific wire URL. Never transfer
            // one between wall-clock variants when the digest entry expires.
            if (prior!=null && (kind.equals("metadata")||!prior.hasValidator())) prior=null;
            for (int attempt=0;;attempt++) {
                check();
                long delay=350L<<attempt;
                HttpURLConnection http=null;
                try {
                    tries=attempt+1;
                    stage="open";
                    http=network.connect(uri);
                    current.set(http);
                    check();
                    configure(http,false);
                    if (prior!=null) prior.validate(http);
                    long sent=System.currentTimeMillis();
                    stage="connect";
                    if (tries==1 && (kind.equals("module") || kind.equals("document"))) log("start",false);
                    http.connect();
                    check();
                    stage="headers";
                    int code=http.getResponseCode();
                    check();
                    if (code==304 && prior!=null) {
                        if (prior.matches(http)) {
                            long t=System.currentTimeMillis();
                            ResourceCache.Entry refreshed=ResourceCache.policy(http,prior,prior.body,prior.hash,prior.mime,sent,t);
                            storage=cache.put(key,refreshed)?"revalidated":"validated-once";
                            return cached(prior);
                        }
                        cache.put(key,null);
                        prior=null;
                        if (attempt==ATTEMPTS-1) throw new Failure("Invalid cache validator");
                    } else if (code>=300 && code<400) {
                        throw new Failure("Unexpected redirect or validator");
                    } else {
                        long wait=retryAfter(http.getHeaderField("Retry-After"));
                        if (attempt<ATTEMPTS-1 && transientStatus(code) && wait<=3000) {
                            delay=Math.max(wait,delay);
                            log("retry-http-"+code,true);
                        } else {
                            String mime=http.getContentType();
                            if (mime==null || mime.length()>512) mime="application/octet-stream";
                            stage="body";
                            byte[] bytes=get && code!=204 ? body(http,code) : new byte[0];
                            check();
                            if (get && code==200) {
                                stage="verify";
                                String hash=ResourceCache.digest(bytes);
                                if (pin!=null && !pin.equals(hash))
                                    throw new Failure(kind.equals("metadata")?"Metadata digest mismatch":"Script digest mismatch");
                                if (key!=null) {
                                    stage="store";
                                    ResourceCache.Entry entry=ResourceCache.policy(http,null,bytes,hash,mime,sent,System.currentTimeMillis());
                                    storage=cache.put(key,entry)?"stored":entry==null?"policy-skip":"write-error";
                                }
                            } else if (get && pin!=null && code>=200 && code<300) {
                                throw new Failure(kind.equals("metadata")?"Incomplete metadata response":"Incomplete script response");
                            }
                            return new Response(code,mime,bytes);
                        }
                    }
                } catch (IOException e) {
                    log(e instanceof SocketTimeoutException?"timeout":e instanceof SSLException?"tls":
                        e instanceof UnknownHostException?"dns":e instanceof ConnectException?"connect-failed":
                        e instanceof EOFException?"truncated":e instanceof Failure?"rejected":"io",true);
                    if (attempt==ATTEMPTS-1 || e instanceof Failure || e instanceof SSLException ||
                        e instanceof ProtocolException || e instanceof FileNotFoundException) throw e;
                } finally {
                    if (http!=null && current.compareAndSet(http,null)) http.disconnect();
                }
                check();
                retries.incrementAndGet();
                report(true);
                stage="backoff";
                Thread.sleep(delay);
            }
        }

        void configure(HttpURLConnection http,boolean cacheOnly) throws IOException {
            http.setUseCaches(cacheOnly);
            http.setInstanceFollowRedirects(false);
            http.setRequestMethod(method);
            http.setConnectTimeout(7000);
            http.setReadTimeout(14000);
            http.setRequestProperty("Accept","*/*");
            http.setRequestProperty("Accept-Encoding","gzip");
            http.setRequestProperty("User-Agent",AGENT);
            if (cacheOnly) http.setRequestProperty("Cache-Control","only-if-cached");
        }

        Response cached(ResourceCache.Entry e) {
            hits.incrementAndGet();
            received.addAndGet(e.body.length);
            bytesRead+=e.body.length;
            return new Response(200,e.mime,e.body);
        }

        // Android's only-if-cached returns 504 on a miss. No max-stale,
        // revalidation or fallback networking on this path. A hit is held
        // to the same policy and decoded-byte pin as an ordinary download.
        Response migrate(URI uri,String key,String pin) throws InterruptedException {
            stage="platform";
            storage="platform-miss";
            HttpURLConnection http=null;
            try {
                http=platform.connect(uri);
                current.set(http);
                check();
                configure(http,true);
                if (http.getResponseCode()!=200) return null;
                check();
                long now=System.currentTimeMillis(),date=ResourceCache.date(http.getHeaderField("Date"));
                String mime=http.getContentType();
                if (date<0 || date>now+60000 || mime==null) return null;
                // Include time resident in the previous cache when aging
                // an entry. Reject stale or private headers before the body.
                final long sent=Math.min(now,date);
                ResourceCache.Entry policy=ResourceCache.policy(http,null,new byte[0],"",mime,sent,now);
                if (policy==null || !policy.fresh(now)) { storage="platform-stale"; return null; }
                byte[] bytes=body(http,200);
                check();
                String hash=ResourceCache.digest(bytes);
                if (pin!=null && !pin.equals(hash)) { storage="platform-mismatch"; return null; }
                ResourceCache.Entry entry=ResourceCache.policy(http,null,bytes,hash,mime,sent,now);
                if (entry==null || !entry.fresh(System.currentTimeMillis())) return null;
                storage=cache.put(key,entry)?"migrated":"platform-hit";
                hits.incrementAndGet();
                return new Response(200,mime,bytes);
            } catch (IOException | RuntimeException unavailable) {
                storage="platform-error";
                return null;
            } finally {
                if (http!=null && current.compareAndSet(http,null)) http.disconnect();
            }
        }

        byte[] body(HttpURLConnection c,int code) throws IOException,InterruptedException {
            long length=c.getContentLengthLong();
            if (length>MAX_BYTES) throw new Failure("File exceeds resource budget");
            InputStream raw=code>=400?c.getErrorStream():c.getInputStream();
            if (raw==null) return new byte[0];
            String encoding=c.getContentEncoding();
            boolean gzip="gzip".equalsIgnoreCase(encoding);
            try (InputStream source=raw; InputStream in=gzip?new GZIPInputStream(source):source) {
                if (encoding!=null && !gzip && !"identity".equalsIgnoreCase(encoding))
                    throw new Failure("Unsupported content encoding");
                if (!gzip && length>=0) {
                    byte[] out=new byte[(int)length];
                    for (int at=0;at<out.length;) {
                        check();
                        int n=in.read(out,at,Math.min(65536,out.length-at));
                        if (n<0) throw new EOFException();
                        received.addAndGet(n);
                        bytesRead+=n;
                        at+=n;
                    }
                    return out;
                }
                ByteArrayOutputStream out=new ByteArrayOutputStream();
                byte[] buf=new byte[32768];
                for (int n;(n=in.read(buf))!=-1;) {
                    check();
                    if (out.size()+n>MAX_BYTES) throw new Failure("File exceeds resource budget");
                    received.addAndGet(n);
                    bytesRead+=n;
                    out.write(buf,0,n);
                }
                return out.toByteArray();
            }
        }
    }

    private static boolean transientStatus(int status) {
        return status==408 || (status>=500 && status<600 && status!=501 && status!=505);
    }
    private static long retryAfter(String value) {
        if (value==null) return 0;
        long ms=ResourceCache.seconds(value);
        return ms>=0?ms:Math.max(0,ResourceCache.date(value)-System.currentTimeMillis());
    }

    private static final class Response {
        final int status;
        final String mime,error;
        final byte[] body;
        Response(int code,String mime,byte[] data) { status=code;this.mime=mime;body=data;error=null; }
        Response(String error) { status=0;mime=null;body=null;this.error=error; }
    }
}

// Builds a single arm64 APK using the Android SDK and the workspace's Rust toolchain.
// Run from any directory with Node 24; neither Android Studio nor a global Gradle is needed.
import { build } from 'esbuild';
import { nativeThree } from './tools/three-plugin.ts';
import { androidWgpuConfig } from './native/wgpu.ts';
import { validateInput } from './catalog/capabilities.ts';
import { mkdirSync, cpSync, readFileSync, writeFileSync, copyFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { homedir } from 'node:os';

const root = import.meta.dirname, out = resolve(root, '../out/android');
const cache = process.env.THREERT_ANDROID_HOME ?? join(homedir(), '.cache/threert-android');
const sdk = process.env.ANDROID_HOME;
const ndk = process.env.ANDROID_NDK_HOME ?? join(cache,'ndk');
const tool = process.env.ANDROID_BUILD_TOOLS ?? (sdk ? join(sdk,'build-tools/35.0.0') : join(cache,'build-tools/android-15'));
const jar = process.env.ANDROID_JAR ?? join(sdk ? join(sdk,'platforms') : join(cache,'platform'), 'android-35/android.jar');
const jdk = process.env.JAVA_HOME ?? join(cache,'jdk/Contents/Home');
const pre = join(ndk,'toolchains/llvm/prebuilt',process.platform==='darwin'?'darwin-x86_64':'linux-x86_64');
const jsc = process.env.THREERT_JSC_LIB_DIR ?? join(cache,'modern/oven-groups');
const bin = join(jdk,'bin');
const flags = new Set(process.argv.slice(2));
const profile = flags.has('--release')?'release':'device';
const env = {...process.env, JAVA_HOME:jdk, PATH:bin+':'+process.env.PATH,
  CXX_aarch64_linux_android:join(pre,'bin/aarch64-linux-android29-clang++'),
  AR_aarch64_linux_android:join(pre,'bin/llvm-ar'),
  THREERT_JSC_LIB_DIR:jsc, CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER:join(pre,'bin/aarch64-linux-android29-clang'),
  CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS:'--cfg pocket_guest_jsc_linux'};
const exec = (s:string, ...args:string[])=>execFileSync(s,args,{cwd:out,env,stdio:'inherit'});
const fresh=(dir:string)=>{const path=join(out,dir);rmSync(path,{recursive:true,force:true});mkdirSync(path,{recursive:true});return path;};
const assets=fresh('assets');
const js=async (file:string,entry:string,extra={})=>{
  await build({entryPoints:[join(root,entry)],outfile:join(assets,file+'.js'),bundle:true,
    legalComments:'external', minify:!flags.has('--debug-js'), target:'es2019',
    format:'iife', platform:'browser', define:{__ANDROID_HOST__:'true',__DEVELOPMENT__:String(profile==='device'),'process.env.NODE_ENV':'"production"'},...extra});
};
await Promise.all([
  js('runtime','runtime/boot.ts'),js('hud','runtime/hud.ts'),
  js('ui','ui/index.ts',{target:'es2019'}),
  js('player','runtime/player.ts'),
  js('pad','catalog/pad.ts'),
  ...(profile==='device'?[js('reference','bench/reference.ts'),js('three-reference','runtime/three.ts')]:[]),
  js('showcase','runtime/showcase.ts'),
  js('three','runtime/three.ts',{plugins:[nativeThree()]})
]);
const rustNotices=join(root,'native/licenses');
if(existsSync(rustNotices))cpSync(rustNotices,join(assets,'licenses/native'),{recursive:true});
const notices=join(root,'tools/jsc/notices');
if(existsSync(notices))cpSync(notices,join(assets,'licenses/jsc'),{recursive:true});
copyFileSync(join(root,'tools/jsc/locked_arrays.c'),join(assets,'licenses/jsc/locked_arrays.c'));
copyFileSync(join(root,'catalog/modules.json'),join(assets,'modules.json'));
const plans=JSON.parse(readFileSync(join(assets,'modules.json'),'utf8'));
if(profile==='release'){
  for(const {modules} of Object.values<any>(plans))
    for(const plan of Object.values<any>(modules))delete plan.referenceOffset;
  writeFileSync(join(assets,'modules.json'),JSON.stringify(plans));
}
// ThreeRT is the player; sources supply titles. catalog/sources.json lists the
// sources this build ships with. The default source (Meshy Land) fills the
// library on first launch with no setup; a fork swaps or adds sources there.
const sourceConfig=JSON.parse(readFileSync(join(root,'catalog/sources.json'),'utf8'));
const sources:any[]=[],games:any[]=[];
for(const {catalog:file,games:listed=[],...source} of sourceConfig.sources){
  let titles=listed.map((game:any)=>({...game}));
  if(file){
    // A hosted catalog: every title needs a module plan that matches its entry.
    const feed=JSON.parse(readFileSync(join(root,'catalog',file),'utf8'));
    titles=feed.games.slice();
    const spare=feed.supplemental?.[0];
    if(spare)titles.push({...spare,badge:'Solo benchmark'});
    for(const game of titles){
      const plan=plans[game.slug]?.modules[game.entry];
      if(!plan || plan.sha256!==game.entrySha256||!plan.path) throw Error('Rebuild module plans for '+game.slug);
      if(game.roomRequired)game.badge='Room required';
    }
    source.name??=feed.provider;
    source.url??=feed.source;
    if(feed.asOf)source.updated=new Date(feed.asOf).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
  }
  for(const game of titles)game.source=source.id;
  sources.push(source);
  games.push(...titles);
}
if(sources.filter(s=>s.default).length!==1)throw Error('catalog/sources.json needs exactly one default source');
// Each title says how it can be played and what that needs (android/INPUT.md), so
// a device can tell before opening it. Only a local project is unknown until it runs.
const local=new Set(sources.filter(s=>s.kind==='local').map(s=>s.id));
const inputProblems=games.flatMap(game=>local.has(game.source)&&!game.input?[]:validateInput(game.input,game.slug));
if(inputProblems.length)throw Error('Catalog input declarations:\n'+inputProblems.join('\n'));
writeFileSync(join(assets,'catalog.json'),JSON.stringify({provider:sources.find(s=>s.default).name,sources,games}));
if (flags.has('--js-only')) process.exit(0);
if (!flags.has('--reuse-native')) {
  exec('cargo','--config',androidWgpuConfig(),'build','--locked','--profile',profile,'--manifest-path',join(root,'native/Cargo.toml'),'--target','aarch64-linux-android');
}
const libs=fresh('lib/arm64-v8a');
copyFileSync(join(jsc,'libjsc.so'),join(libs,'libjsc.so'));
copyFileSync(join(pre,'sysroot/usr/lib/aarch64-linux-android/libc++_shared.so'),join(libs,'libc++_shared.so'));
copyFileSync(process.env.THREERT_ANDROID_NATIVE_LIBRARY ?? join(root,'native/target/aarch64-linux-android',profile,'libthreert_android.so'),join(libs,'libthreert_android.so'));
const classes=fresh('classes');
const files = (p:string,ext:string)=>readdirSync(p,{recursive:true,encoding:'utf8'}).filter(s=>s.endsWith(ext)).map(s=>join(p,s));
exec(join(bin,'javac'),'-source','17','-target','17','-encoding','UTF-8','-Xlint:unchecked','-classpath',jar,'-d',classes,...files(join(root,'app/src'),'.java'),
    ...files(join(root,profile==='device'?'bench/dev':'app/release'),'.java'));
exec(join(tool,'d8'),'--release','--min-api','29','--lib',jar,'--output',out,...files(classes,'.class'));
exec(join(tool,'aapt2'),'compile','--dir',join(root,'app/res'),'-o','res.zip');
exec(join(tool,'aapt2'),'link',...(profile==='device'?['--debug-mode']:[]),'-o','base.apk','-I',jar,'--manifest',join(root,'app/AndroidManifest.xml'),'-A',assets,'--min-sdk-version','29','--target-sdk-version','35','res.zip');
exec('zip','-q','-9','base.apk','classes.dex',...readdirSync(libs).filter(x=>x.endsWith('.so')).map(x=>'lib/arm64-v8a/'+x));
exec(join(tool,'zipalign'),'-f','-P','16','4','base.apk','aligned.apk');
const key=process.env.THREERT_ANDROID_KEY ?? join(cache,'dev-key.pk8');
const cert=process.env.THREERT_ANDROID_CERT ?? join(cache,'dev-cert.pem');
if (!existsSync(key) || !existsSync(cert)) throw Error('Configure signing files. See android/README.md.');
exec(join(tool,'apksigner'),'sign','--key',key,'--cert',cert,'--out','ThreeRT.apk','aligned.apk');
exec(join(tool,'apksigner'),'verify','--verbose', 'ThreeRT.apk');
const apk=readFileSync(join(out,'ThreeRT.apk'));
console.log(`${out}/ThreeRT.apk · ${(apk.length/1048576).toFixed(1)} MiB · ${createHash('sha256').update(apk).digest('hex')}`);

// Three r187 emits a fresh branch per material property. On the pinned ENT
// revision this clones a 27-cell noise loop three times inside a single shader
// and can reset the Adreno 610. Fuse the pure, same-predicate expressions so
// color, roughness, coat and bump still use the exact same noise and uniforms.
// Match this audited graph only. No substitutions in publisher modules.
type Branch = {let: Map<string,string>; writes: string[]};
function mergeExpression(block:string, group:Branch) {
  let field='';
  for(const stmt of block.trim().split(/\s*;\s*/)) {
    if(!stmt)continue;
    const assignment=/^(let nodeConst\d+|nodeVar\d+) = (.+)$/.exec(stmt);
    if(!assignment||field)return '';
    const [,id,expression]=assignment;
    // The procedural functions in this revision are pure. All references
    // apart from the branch-local constants must be immutable inputs.
    const ids=expression.match(/[a-zA-Z_]\w*/g)??[];
    if(!ids.every(x=>/^(?:fn\d+|nodeVarying\d+|object|nodeUniform\d+|mix|smoothstep|clamp|length|fwidth|vec3|f32)$/.test(x)||group.let.has(x)))return '';
    if(id.startsWith('let ')){
      const key=id.slice(4);
      if(group.let.has(key)&&group.let.get(key)!==expression)return '';
      group.let.set(key,expression);
    }else{
      field=id;
      group.writes.push(stmt+';');
    }
  }
  return field;
}
function body(branch:Branch){
  return [...Array.from(branch.let,([id,e])=>'let '+id+' = '+e+';'),...branch.writes].join('\n');
}

export function fuseFaceBranches(code:string) {
  const start=code.indexOf('@fragment');
  if(start<0||!code.includes('front_facing')||!code.includes('fwidth(')||!code.includes('ClearcoatRoughness'))return code;
  const main=code.slice(start);
  const matches=[...main.matchAll(/if \( isFront \) \{([^{}]+)\} else \{([^{}]+)\}/g)];
  if(matches.length!==4||main.slice(0,matches[0].index).includes('if ('))return code;
  const a:Branch={let:new Map(),writes:[]},b:Branch={let:new Map(),writes:[]};
  for(let i=0;i<4;i++){
    if(mergeExpression(matches[i][1],a)!=='nodeVar'+i ||
       mergeExpression(matches[i][2],b)!=='nodeVar'+i)return code;
  }
  if(a.let.size!==2||b.let.size!==2||!main.includes('dpdx( nodeVar3 )'))return code;
  const merged='if ( isFront ) {\n'+body(a)+'\n} else {\n'+body(b)+'\n}';
  let source=main;
  for(let i=3;i>=0;i--){
    const pos=matches[i].index!;
    source=source.slice(0,pos)+(i===0?merged:'')+source.slice(pos+matches[i][0].length);
  }
  return code.slice(0,start)+source;
}

// These r187 shader terms are finite pure functions of position multiplied
// by an analytic pixel-footprint filter. Many vanish exactly at handheld
// resolutions. Compute the derivatives before the branch and do the expensive
// work only for visible wavelengths. Leave unknown syntax untouched.
export function filterNoise(code:string) {
  const pos=code.indexOf('@fragment');
  if(pos<0||!code.includes('fwidth( nodeVarying')||code.includes('trtWeight'))return code;
  const pattern=/let (nodeConst\d+) = \( (\( [^;{}\n]*?fn\d+\( \( (nodeVarying\d+) \* vec3<f32>\( (\d+\.\d+) \)[^;{}\n]*?\)) \* (clamp\( \( 1\.6 - \( \( length\( fwidth\( \3 \) \) \* \4 \) \* 2\.2 \) \), 0\.0, 1\.0 \)) \);/g;
  let n=0;
  const main=code.slice(pos).replace(pattern,(line,name,cost,_position,_scale,weight)=>{
    if(!cost.startsWith('( ( fn')&&!cost.startsWith('( 1.0 - smoothstep('))return line;
    if((cost.match(/\(/g)||[]).length!==(cost.match(/\)/g)||[]).length)return line;
    if(/dpdx|dpdy|fwidth|nodeVar\d+|texture|atomic|output|select|subgroup/.test(cost))return line;
    const mask='trtWeight'+(n++);
    return 'let '+mask+' = '+weight+';\nvar '+name+' : f32 = 0.0;\n'+
      'if ( '+mask+' > 0.0 ) { '+name+' = '+cost+' * '+mask+'; }';
  });
  return code.slice(0,pos)+main;
}

export function installGrain(renderer:any,boot:any){
  if(boot.tune==='stock'||boot.preset==='rapid')return;
  const backend=renderer.backend;
  const create=backend?.createProgram;
  if(typeof create!=='function')return;
  backend.createProgram=function(p:any){
    if(p.stage!=='fragment')return create.call(this,p);
    const src=p.code;
    try {
      const fused=fuseFaceBranches(src);
      p.code=filterNoise(fused);
      if(boot.diagnostic&&p.code!==src)(globalThis as any).__androidPost?.(JSON.stringify({
        type:'diagnostic',grain:{fused:src!==fused,masks:(p.code.match(/let trtWeight/g)??[]).length}
      }));
      return create.call(this,p);
    } finally { p.code=src; }
  };
}

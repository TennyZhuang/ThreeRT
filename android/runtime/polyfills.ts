// Features absent in the small JSC distribution used on older Android devices.
if(!Object.hasOwn)Object.defineProperty(Object,'hasOwn',{value:(obj:object,key:PropertyKey)=>Object.prototype.hasOwnProperty.call(obj,key)});
if(!String.prototype.replaceAll)Object.defineProperty(String.prototype,'replaceAll',{value:function(source:string|RegExp,dest:string){return typeof source==='string'?String(this).split(source).join(dest):String(this).replace(source,dest);}});
if(!Array.prototype.at)Object.defineProperty(Array.prototype,'at',{value:function(i:number){return this[i<0?this.length+i:i];}});

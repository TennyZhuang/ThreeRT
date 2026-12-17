import assert from 'node:assert/strict';
import test from 'node:test';
import {installHudBlobs} from '../../runtime/dom/previews.ts';

for (const prefix of ['blob:threert/', 'blob:https://example.com/id-']) {
  test('HUD resolves only live, referenced and bounded image blobs from '+prefix, async () => {
    let next=0,updates=0;
    const URL={
      createObjectURL(_blob:Blob){return prefix+(++next);},
      revokeObjectURL(_url:string){},
    };
    const rewrite=installHudBlobs({URL,btoa},()=>updates++);
    const img=new Blob(['hi'],{type:'image/png'});
    const u=URL.createObjectURL(img),revoked=URL.createObjectURL(img);
    const huge=URL.createObjectURL(new Blob([new Uint8Array(512*1024+1)],{type:img.type}));
    const other=URL.createObjectURL(new Blob(['a'],{type:'text/plain'}));
    URL.createObjectURL(img);
    const src='<img src="'+u+'"><div style="background:url('+u+')"></div>';
    const rest=[revoked,huge,other,prefix+'99'].join(' ');
    assert.equal(rewrite(src+' '+rest),src+' '+rest);
    URL.revokeObjectURL(revoked);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(updates,1);
    assert.equal(rewrite(src),src.replaceAll(u,'data:image/png;base64,aGk='));
    assert.equal(rewrite(rest),rest);
    URL.revokeObjectURL(u);
    assert.equal(rewrite(src),src);
  });
}

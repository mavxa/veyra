'use strict';
'require view';
'require rpc';
return view.extend({
  handleSave:null,handleSaveApply:null,handleReset:null,
  render:function(){
    const base=L.resource('veyra') + '/';
    window.veyraMetrics=rpc.declare({object:'veyra',method:'metrics',reject:true});
    window.veyraSettings=rpc.declare({object:"veyra",method:"settings",reject:true});
    window.veyraConfigure=rpc.declare({object:"veyra",method:"configure",params:["payload"],reject:true});
    window.veyraProbe=rpc.declare({object:'veyra',method:'probe',params:['id'],reject:true});
    window.veyraApply=rpc.declare({object:'veyra',method:'apply',reject:true});
    const status=rpc.declare({object:'veyra',method:'status',reject:true});
    const update=rpc.declare({object:'veyra',method:'update',params:['payload'],reject:true});
    const root=E('div',{id:'veyra'});
    window.veyraRequest=(action,args)=>action==='list'?status():update(JSON.stringify({...args,action}));
    const script=E('script',{type:'module',src:base+'app.js?v=6'});
    return E('div',{},[E('link',{rel:'stylesheet',href:base+'app.css?v=6'}),root,script]);
  }
});

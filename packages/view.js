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
    for(const method of ["stop","usage","diagnostics","history","exitinfo","importlists"]) window["veyra_"+method]=rpc.declare({object:"veyra",method,reject:true});
    const probe=rpc.declare({object:'veyra',method:'probe',params:['ids'],reject:true});
    window.veyraProbe=(ids,service)=>probe(JSON.stringify(service?{ids,service}:ids));
    window.veyraBoot=rpc.declare({object:"veyra",method:"autostart",params:["enabled"],reject:true});
    window.veyraApply=rpc.declare({object:'veyra',method:'apply',reject:true});
    const status=rpc.declare({object:'veyra',method:'status',reject:true});
    const update=rpc.declare({object:'veyra',method:'update',params:['payload'],reject:true});
    const root=E('div',{id:'veyra'});
    window.veyraRequest=(action,args)=>action==='list'?status():update(JSON.stringify({...args,action}));
    const script=E('script',{type:'module',src:base+'app.js?v=35'});
    return E('div',{},[E('link',{rel:'stylesheet',href:base+'app.css?v=35'}),root,script]);
  }
});

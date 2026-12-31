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
    const readPage=rpc.declare({object:"veyra",method:"status",params:["page"],reject:true});
    const send = args => update(JSON.stringify(args));
    window.veyraRequest = async (action, args = {}) => {
      const page = 32 * 1024;
      const bytes = action === 'routes' && new TextEncoder().encode(JSON.stringify(args.routes));
      let result;
      if (bytes && bytes.length > page) {
        if (bytes.length > 4194304) return {error:'route limit'};
        for (let offset=0; offset<bytes.length; offset+=page) {
          const chunk=btoa(String.fromCharCode(...bytes.subarray(offset,offset+page)));
          result=await send({action:'route-upload',chunk,offset,token:result?.token,
            finish:offset+page>=bytes.length,live:args.live,routeVersion:args.routeVersion});
          if (result.error) return result;
        }
      } else {
        result=await (action==='list'?status():send({...args,action}));
      }
      if (result.routeBytes) {
        const data = new Uint8Array(result.routeBytes);
        for (let offset=0;offset<data.length;offset+=page) {
          const part=await readPage(JSON.stringify({routeVersion:result.routeVersion,offset}));
          if (part.error) return part;
          const raw=atob(part.chunk);
          if (raw.length!==Math.min(page,data.length-offset)) throw Error('Incomplete routes');
          for(let i=0;i<raw.length;i++) data[offset+i]=raw.charCodeAt(i);
        }
        result.routes=JSON.parse(new TextDecoder().decode(data));
      }
      return result;
    };
    const script=E('script',{type:'module',src:base+'app.js?v=REVISION'});
    return E('div',{},[E('link',{rel:'stylesheet',href:base+'app.css?v=REVISION'}),root,script]);
  }
});

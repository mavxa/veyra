import {read,save,ttl} from "./history";
import { useRef, useState } from "react";
declare global {
  interface Window {
    veyraProbe?: (id: string) => Promise<{ ms?: number; error?: string;cold?:number;reused?:boolean }>;
  }
}
export function useLatency() {
  type Sample={time:number;ms?:number;error?:string;cold?:number;reused?:boolean}
 const [samples,set]=useState<Record<string,Sample>>(()=>read("latency")??{})
 const results:Record<string,string|number>={}
 for(const [id,r] of Object.entries(samples)){
 if(Date.now()-r.time>=ttl)continue
 results[id]=r.ms??(r.error==="timeout"?"Нет ответа":r.error==="inactive"?"Не применён":r.error==="rpc"?"Ошибка RPC":"Ошибка")
 }
 function title(id:string){
 const r=samples[id]
 if(!r?.cold||results[id]===undefined)return "Время HTTPS-запроса через применённый узел"
 return (r.reused?"Повторный запрос. ":"Первый запрос. ")+"Подключение "+r.cold+" мс"
 }
 function record(id:string,r:Sample){
 const next={...samplesRef.current,[id]:r}
 for(const key of Object.keys(next))if(Date.now()-next[key].time>=ttl)delete next[key]
 samplesRef.current=next;save("latency",next);set(next)
 }
 const samplesRef=useRef(samples)
 const     [current, show] = useState(""),
    [progress, report] = useState("");
  const stop = useRef(false);
  async function check(ids: string[]) {
    if (!window.veyraProbe || current) return;
    stop.current = false;
    const unique = [...new Set(ids)];
    let done = 0;
    for (const id of unique) {
      if (stop.current) break;
      show(id);
      report(done + " / " + unique.length);
      try {
        let r = await window.veyraProbe(id);
        for (let retry = 0; r.error === "busy" && retry < 8; retry++) {
          report("Ожидание очереди " + done + " / " + unique.length);
          await new Promise((resolve) => setTimeout(resolve, 750));
          if (stop.current) break;
          r = await window.veyraProbe(id);
        }
        if (r.error === "busy") {
          show("");
          report(
            (stop.current
              ? "Остановлено"
              : "Измеритель занят, повторите позже") +
              " " +
              done +
              " / " +
              unique.length,
          );
          return;
        }
        record(id,{...r,time:Date.now()})
      } catch {record(id,{error:"rpc",time:Date.now()})}
      done++;
    }
    show("");
    report(
      (stop.current ? "Остановлено" : "Проверено") +
        " " +
        done +
        " / " +
        unique.length,
    );
  }
  return {
    results,title,
    current,
    progress,
    check,
    cancel: () => {
      stop.current = true;
    },
  };
}

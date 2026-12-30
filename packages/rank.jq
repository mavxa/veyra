# [jitter weight in percent, full loss penalty in ms, preferred delay factor]
([[50,600,0.85],[150,1000,0.85],[30,1800,0.85],[100,3000,0.85],[50,600,0.60],
  [($ARGS.named.jitter//50),($ARGS.named.loss//600),0.85]][$ARGS.named.profile//0]) as $weights |
[.outbounds[].tag|select(startswith("node-"))|.[5:]] as $ids |
($ARGS.named.started//0) as $start |
# A busy probe lock can skip a batch. Never promote an old result from that batch.
if any($ids[]; . as $id | ($history[0][$id][-1][0]//0)>=$start) then
[$ids[] as $id |
 select($id==$current or ($history[0][$id][-1][0]//0)>=$start) |
 ($history[0][$id]//[] | map(select(.[0]>$now-3600)) | .[-5:] | map(.[1])) as $samples |
 # Only the incumbent may survive a missed final probe.
 select($id==$current or $samples[-1]!=null) |
 ($samples|map(select(.!=null))) as $ok |
 # After a pair of failures wait for two successful probes before re-entry.
 select(($ok|length)>0 and ($ok|length)*2>=($samples|length) and
    (($samples|index([null,null]))==null or ($samples[-2:]|all(.!=null)))) |
 {id:$id, score:(($ok|add)/($ok|length) * (if (($ARGS.named.preferred//[])|index($id))!=null then $weights[2] else 1 end) + $weights[1]*(1-($ok|length)/($samples|length)) + (($ok|max)-($ok|min))*$weights[0]/100)}]
 |sort_by(.score) | .[0] as $best | map(select(.id==$current))[0] as $old |
 if $old and ($age<($ARGS.named.hold//300) or $best.score+25>=$old.score*0.8) then $old.id else ($best.id//"") end
else "skip" end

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
 |sort_by(.score) | .[1] as $runner | .[0] as $best | map(select(.id==$current))[0] as $old |
 ($ARGS.named.threshold//15) as $pct |
 if $old==null then {id:($best.id//""),why:(if $current=="" then "initial" else "failed" end)}
 elif $best.id==$current then {id:$current,why:"best"}
 elif $old.score-$best.score<5 or $best.score*100>$old.score*(100-$pct)
 then {id:$current,why:"margin"}
 elif $age<($ARGS.named.hold//300) then {id:$current,why:"hold",pending:$best.id}
 elif $best.id!=$ARGS.named.confirm then {id:$current,why:"confirm",pending:$best.id}
 else {id:$best.id,why:"score"} end |
 if .id==$best.id then .+{score:$best.score,other:$runner}
 else .+{score:$old.score,other:$best} end
else {id:"skip"} end |
# A running pre-upgrade worker expects a bare tag until its next restart.
if $ARGS.named.details==true then . else .id end

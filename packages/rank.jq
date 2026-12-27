# Last five probes. Lower scores favour low delay, low jitter and few failures.
[.outbounds[].tag|select(startswith("node-"))|.[5:]] as $ids |
[$ids[] as $id |
 ($history[0][$id]//[] | map(select(.[0]>$now-3600)) | .[-5:] | map(.[1])) as $samples |
 ($samples|map(select(.!=null))) as $ok |
 select(($ok|length)>0 and $samples[-2:]!=[null,null] and ($ok|length)*2>=($samples|length)) |
 {id:$id, score:(($ok|add)/($ok|length) * (if (($ARGS.named.preferred//[])|index($id))!=null then 0.85 else 1 end) + 600*(1-($ok|length)/($samples|length)) + (($ok|max)-($ok|min))/2)}]
 |sort_by(.score) | .[0] as $best | map(select(.id==$current))[0] as $old |
 if $old and ($age<($ARGS.named.hold//300) or $best.score+25>=$old.score*0.8) then $old.id else ($best.id//"") end

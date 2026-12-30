-- Apache Solr JSON Request API workload, aligned 1:1 with serenedb (Q01-Q92).

-- Q01 task=count filter=term freq=hi
{"query":"Body:error","limit":0}
-- Q02 task=count filter=term freq=lo
{"query":"Body:payment","limit":0}
-- Q03 task=count filter=and freq=hi (AND, 2 tokens)
{"query":"+Body:failed +Body:order","limit":0}
-- Q04 task=count filter=and freq=hi (AND, 4 tokens)
{"query":"+Body:failed +Body:charge +Body:card +Body:cache","limit":0}
-- Q05 task=count filter=and freq=lo (AND, 8 tokens)
{"query":"+Body:failed +Body:send +Body:order +Body:confirmation +Body:email +Body:service +Body:expected +Body:post","limit":0}
-- Q06 task=count filter=or freq=hi (OR, 2 tokens)
{"query":"Body:error Body:failed","limit":0}
-- Q07 task=count filter=or freq=hi (OR, 4 tokens)
{"query":"Body:connection Body:request Body:conversion Body:post","limit":0}
-- Q08 task=count filter=or freq=mid (OR, 8 tokens)
{"query":"Body:payment Body:exception Body:refused Body:send Body:confirmation Body:email Body:expected Body:deadline","limit":0}
-- Q09 task=count filter=or,minmatch freq=hi (>=2 of 4)
{"query":"{!edismax qf=Body mm=2 v=\"error failed charge cache\"}","limit":0}
-- Q10 task=count filter=phrase freq=mid (phrase, 2 tokens)
{"query":"Body:\"place order\"","limit":0}
-- Q11 task=count filter=phrase freq=mid (phrase, 4 tokens)
{"query":"Body:\"failed to place order\"","limit":0}
-- Q12 task=count filter=phrase freq=lo (phrase, 8 tokens)
{"query":"Body:\"post to email service expected 200 got 500\"","limit":0}
-- Q13 task=count filter=phrase,proximity freq=hi (failed within 2 of order)
{"query":"Body:\"failed order\"~2","limit":0}
-- Q14 task=count filter=phrase,or freq=hi (phrase OR term)
{"query":"(Body:\"failed to place order\") (Body:charge)","limit":0}
-- Q15 task=count filter=phrase,and freq=mid (phrase AND term)
{"query":"+(Body:\"failed to place order\") +(Body:charge)","limit":0}
-- Q16 task=count filter=regexp freq=hi (charg.*)
{"query":"Body:/charg.*/","limit":0}
-- Q17 task=count filter=regexp freq=hi (ord.*)
{"query":"Body:/ord.*/","limit":0}
-- Q18 task=count filter=regexp freq=mid (conn.*)
{"query":"Body:/conn.*/","limit":0}
-- Q19 task=count filter=regexp freq=hi (single-char wildcard mid: c.che -> cache)
{"query":"Body:/c.che/","limit":0}
-- Q20 task=count filter=prefix freq=mid (conn)
{"query":"Body:conn*","limit":0}
-- Q21 task=count filter=prefix freq=hi (charg)
{"query":"Body:charg*","limit":0}
-- Q22 task=count filter=fuzzy freq=mid (levenshtein distance 1)
{"query":"Body:connection~1","limit":0}
-- Q23 task=count filter=fuzzy freq=mid (levenshtein distance 2)
{"query":"Body:connection~2","limit":0}
-- Q24 task=count filter=fuzzy,prefix freq=mid (levenshtein-2 AND prefix, same 'conn' root)
{"query":"+(Body:connection~2) +(Body:conn*)","limit":0}
-- Q25 task=count filter=like freq=mid (prefix wildcard conn%)
{"query":"Body:conn*","limit":0}
-- Q26 task=count filter=like freq=hi (suffix wildcard %tion)
{"query":"Body:*tion","limit":0}
-- Q27 task=count filter=like freq=mid (middle wildcard %nnec%)
{"query":"Body:*nnec*","limit":0}
-- Q28 task=count filter=and,negation freq=hi (error but NOT cache)
{"query":"+(Body:error) -(Body:cache)","limit":0}
-- Q29 task=count filter=or,negation freq=hi (error/failed, excluding charge)
{"query":"+(Body:error Body:failed) -(Body:charge)","limit":0}
-- Q30 task=count filter=term,window freq=hi (term + Timestamp BETWEEN 6h)
{"query":"+(Body:error)","limit":0,"filter":["Timestamp:[2025-09-23T00:00:00Z TO 2025-09-23T06:00:00Z]"]}
-- Q31 task=count filter=and,window freq=hi (term + service + Timestamp BETWEEN 6h)
{"query":"+(Body:failed)","limit":0,"filter":["ServiceName:\"frontend\"","Timestamp:[2025-09-23T00:00:00Z TO 2025-09-23T06:00:00Z]"]}
-- Q32 task=count filter=or,window freq=mid (8-token OR within a BETWEEN 6h window)
{"query":"+(Body:payment Body:exception Body:refused Body:send Body:confirmation Body:email Body:expected Body:deadline)","limit":0,"filter":["Timestamp:[2025-09-23T00:00:00Z TO 2025-09-23T06:00:00Z]"]}
-- Q33 task=top_k filter=term freq=hi
{"query":"Body:charge","limit":100,"params":{"minExactCount":10000},"sort":"score desc","fields":["Timestamp","ServiceName","Body"]}
-- Q34 task=top_k filter=term freq=mid
{"query":"Body:connection","limit":100,"params":{"minExactCount":10000},"sort":"score desc","fields":["Timestamp","ServiceName","Body"]}
-- Q35 task=top_k filter=term freq=lo
{"query":"Body:payment","limit":100,"params":{"minExactCount":10000},"sort":"score desc","fields":["Timestamp","ServiceName","Body"]}
-- Q36 task=top_k filter=and freq=hi (AND, 2 tokens)
{"query":"+Body:failed +Body:order","limit":100,"params":{"minExactCount":10000},"sort":"score desc","fields":["Timestamp","ServiceName","Body"]}
-- Q37 task=top_k filter=and freq=hi (AND, 4 tokens)
{"query":"+Body:failed +Body:charge +Body:card +Body:cache","limit":100,"params":{"minExactCount":10000},"sort":"score desc","fields":["Timestamp","ServiceName","Body"]}
-- Q38 task=top_k filter=and freq=lo (AND, 8 tokens)
{"query":"+Body:failed +Body:send +Body:order +Body:confirmation +Body:email +Body:service +Body:expected +Body:post","limit":100,"params":{"minExactCount":10000},"sort":"score desc","fields":["Timestamp","ServiceName","Body"]}
-- Q39 task=top_k filter=or freq=hi (OR, 2 tokens)
{"query":"Body:error Body:failed","limit":100,"params":{"minExactCount":10000},"sort":"score desc","fields":["Timestamp","ServiceName","Body"]}
-- Q40 task=top_k filter=or freq=hi (OR, 4 tokens)
{"query":"Body:connection Body:request Body:conversion Body:post","limit":100,"params":{"minExactCount":10000},"sort":"score desc","fields":["Timestamp","ServiceName","Body"]}
-- Q41 task=top_k filter=or freq=mid (OR, 8 tokens)
{"query":"Body:payment Body:exception Body:refused Body:send Body:confirmation Body:email Body:expected Body:deadline","limit":100,"params":{"minExactCount":10000},"sort":"score desc","fields":["Timestamp","ServiceName","Body"]}
-- Q42 task=top_k filter=or,minmatch freq=hi (>=2 of 4)
{"query":"{!edismax qf=Body mm=2 v=\"error failed charge cache\"}","limit":100,"params":{"minExactCount":10000},"sort":"score desc","fields":["Timestamp","ServiceName","Body"]}
-- Q43 task=top_k filter=phrase freq=mid (phrase, 2 tokens)
{"query":"Body:\"place order\"","limit":100,"params":{"minExactCount":10000},"sort":"score desc","fields":["Timestamp","ServiceName","Body"]}
-- Q44 task=top_k filter=phrase freq=mid (phrase, 4 tokens)
{"query":"Body:\"failed to place order\"","limit":100,"params":{"minExactCount":10000},"sort":"score desc","fields":["Timestamp","ServiceName","Body"]}
-- Q45 task=top_k filter=phrase freq=lo (phrase, 8 tokens)
{"query":"Body:\"post to email service expected 200 got 500\"","limit":100,"params":{"minExactCount":10000},"sort":"score desc","fields":["Timestamp","ServiceName","Body"]}
-- Q46 task=top_k filter=regexp freq=mid (conn.*)
{"query":"Body:/conn.*/","limit":100,"params":{"minExactCount":10000},"sort":"score desc","fields":["Timestamp","ServiceName","Body"]}
-- Q47 task=top_k filter=prefix freq=hi (charg)
{"query":"Body:charg*","limit":100,"params":{"minExactCount":10000},"sort":"score desc","fields":["Timestamp","ServiceName","Body"]}
-- Q48 task=top_k filter=fuzzy freq=mid (levenshtein distance 1)
{"query":"Body:connection~1","limit":100,"params":{"minExactCount":10000},"sort":"score desc","fields":["Timestamp","ServiceName","Body"]}
-- Q49 task=top_k filter=fuzzy freq=mid (levenshtein distance 2)
{"query":"Body:connection~2","limit":100,"params":{"minExactCount":10000},"sort":"score desc","fields":["Timestamp","ServiceName","Body"]}
-- Q50 task=top_k filter=like freq=mid (prefix wildcard conn%)
{"query":"Body:conn*","limit":100,"params":{"minExactCount":10000},"sort":"score desc","fields":["Timestamp","ServiceName","Body"]}
-- Q51 task=top_k filter=phrase,or freq=hi (phrase OR term)
{"query":"(Body:\"failed to place order\") (Body:charge)","limit":100,"params":{"minExactCount":10000},"sort":"score desc","fields":["Timestamp","ServiceName","Body"]}
-- Q52 task=top_k filter=and,negation freq=hi (error but NOT cache)
{"query":"+(Body:error) -(Body:cache)","limit":100,"params":{"minExactCount":10000},"sort":"score desc","fields":["Timestamp","ServiceName","Body"]}
-- Q53 task=top_k filter=and,window freq=hi (term + service + Timestamp BETWEEN 6h)
{"query":"+(Body:charge)","limit":100,"params":{"minExactCount":10000},"filter":["ServiceName:\"payment\"","Timestamp:[2025-09-23T00:00:00Z TO 2025-09-23T06:00:00Z]"],"sort":"score desc","fields":["Timestamp","ServiceName","Body"]}
-- Q54 task=group_by filter=or freq=hi (key=SeverityText, ordered)
{"query":"Body:error Body:failed","limit":0,"facet":{"by_sev":{"type":"terms","field":"SeverityText","limit":100,"sort":"count desc"}}}
-- Q55 task=group_by filter=term freq=hi (key=SeverityText, ordered)
{"query":"Body:charge","limit":0,"facet":{"by_sev":{"type":"terms","field":"SeverityText","limit":100,"sort":"count desc"}}}
-- Q56 task=group_by filter=and freq=hi (key=SeverityText, NO order by)
{"query":"+Body:failed +Body:order","limit":0,"facet":{"by_sev":{"type":"terms","field":"SeverityText","limit":100,"sort":"count desc"}}}
-- Q57 task=group_by filter=or freq=hi (key=ScopeName, top 20 ordered)
{"query":"Body:error Body:failed","limit":0,"facet":{"by_scope":{"type":"terms","field":"ScopeName","limit":20,"sort":"count desc"}}}
-- Q58 task=group_by filter=regexp freq=hi (key=ScopeName)
{"query":"Body:/charg.*/","limit":0,"facet":{"by_scope":{"type":"terms","field":"ScopeName","limit":20,"sort":"count desc"}}}
-- Q59 task=group_by filter=fuzzy freq=mid (key=ScopeName)
{"query":"Body:connection~1","limit":0,"facet":{"by_scope":{"type":"terms","field":"ScopeName","limit":20,"sort":"count desc"}}}
-- Q60 task=group_by filter=or freq=hi (key=ScopeName, NO order by)
{"query":"Body:error Body:failed","limit":0,"facet":{"by_scope":{"type":"terms","field":"ScopeName","limit":100,"sort":"count desc"}}}
-- Q61 task=group_by filter=term freq=hi (key=minute)
{"query":"Body:error","limit":0,"facet":{"by_minute":{"type":"range","field":"Timestamp","start":"2025-09-23T00:00:00Z","end":"@END@","gap":"+1MINUTE","mincount":1}}}
-- Q62 task=group_by filter=and freq=hi (key=minute)
{"query":"+Body:failed +Body:order","limit":0,"facet":{"by_minute":{"type":"range","field":"Timestamp","start":"2025-09-23T00:00:00Z","end":"@END@","gap":"+1MINUTE","mincount":1}}}
-- Q63 task=group_by filter=phrase freq=mid (key=minute)
{"query":"Body:\"failed to place order\"","limit":0,"facet":{"by_minute":{"type":"range","field":"Timestamp","start":"2025-09-23T00:00:00Z","end":"@END@","gap":"+1MINUTE","mincount":1}}}
-- Q64 task=group_by filter=or freq=hi (key=minute)
{"query":"Body:error Body:failed Body:charge","limit":0,"facet":{"by_minute":{"type":"range","field":"Timestamp","start":"2025-09-23T00:00:00Z","end":"@END@","gap":"+1MINUTE","mincount":1}}}
-- Q65 task=group_by filter=term freq=hi (key=minute, NO order by)
{"query":"Body:error","limit":0,"facet":{"by_minute":{"type":"range","field":"Timestamp","start":"2025-09-23T00:00:00Z","end":"@END@","gap":"+1MINUTE","mincount":1}}}
-- Q66 task=group_by filter=and freq=hi (key=SeverityText, Body term + indexed service)
{"query":"+(Body:failed)","limit":0,"filter":["ServiceName:\"frontend\""],"facet":{"by_sev":{"type":"terms","field":"SeverityText","limit":100,"sort":"count desc"}}}
-- Q67 task=group_by filter=or freq=hi (two keys: SeverityText, ScopeName)
{"query":"Body:error Body:failed","limit":0,"facet":{"by_sev":{"type":"terms","field":"SeverityText","limit":100,"sort":"count desc","facet":{"by_scope":{"type":"terms","field":"ScopeName","limit":20,"sort":"count desc"}}}}}
-- Q68 task=recent filter=and,window freq=hi (recent failed-order logs from checkout)
{"query":"+(+Body:failed +Body:order)","limit":100,"params":{"minExactCount":10000},"filter":["ServiceName:\"checkout\"","Timestamp:[2025-09-23T00:00:00Z TO 2025-09-23T00:30:00Z]"],"sort":"Timestamp desc","fields":["Timestamp","ServiceName","SeverityText","Body"]}
-- Q69 task=recent filter=or,window freq=hi (recent error/failed/charge, severity>=warn)
{"query":"+(Body:error Body:failed Body:charge)","limit":100,"params":{"minExactCount":10000},"filter":["SeverityNumber:[13 TO *]","Timestamp:[2025-09-23T00:00:00Z TO 2025-09-23T00:30:00Z]"],"sort":"Timestamp desc","fields":["Timestamp","ServiceName","SeverityText","Body"]}
-- Q70 task=recent filter=term,window freq=hi (recent error logs in a 6h window)
{"query":"+(Body:error)","limit":100,"params":{"minExactCount":10000},"filter":["Timestamp:[2025-09-23T00:00:00Z TO 2025-09-23T06:00:00Z]"],"sort":"Timestamp desc","fields":["Timestamp","ServiceName","SeverityText","Body"]}
-- Q71 task=recent filter=phrase,window freq=mid (recent 'failed to place order')
{"query":"+(Body:\"failed to place order\")","limit":100,"params":{"minExactCount":10000},"filter":["Timestamp:[2025-09-23T00:00:00Z TO 2025-09-23T06:00:00Z]"],"sort":"Timestamp desc","fields":["Timestamp","ServiceName","SeverityText","Body"]}
-- Q72 task=recent filter=and,window freq=hi (recent payment charges)
{"query":"+(Body:charge)","limit":100,"params":{"minExactCount":10000},"filter":["ServiceName:\"payment\"","Timestamp:[2025-09-23T00:00:00Z TO 2025-09-23T00:30:00Z]"],"sort":"Timestamp desc","fields":["Timestamp","ServiceName","SeverityText","Body"]}
-- Q73 task=recent filter=window (pure time-series tail: recent cart logs, no text search)
{"query":"*:*","limit":100,"params":{"minExactCount":10000},"filter":["ServiceName:\"cart\"","Timestamp:[2025-09-23T00:00:00Z TO 2025-09-23T00:30:00Z]"],"sort":"Timestamp desc","fields":["Timestamp","ServiceName","SeverityText","Body"]}
-- Q74 task=recent filter=regexp,window freq=hi (recent charg* logs in a 6h window)
{"query":"+(Body:/charg.*/)","limit":100,"params":{"minExactCount":10000},"filter":["Timestamp:[2025-09-23T00:00:00Z TO 2025-09-23T06:00:00Z]"],"sort":"Timestamp desc","fields":["Timestamp","ServiceName","SeverityText","Body"]}
-- Q75 task=recent filter=or,window freq=mid (recent connection/request/conversion logs)
{"query":"+(Body:connection Body:request Body:conversion)","limit":100,"params":{"minExactCount":10000},"filter":["Timestamp:[2025-09-23T00:00:00Z TO 2025-09-23T00:30:00Z]"],"sort":"Timestamp desc","fields":["Timestamp","ServiceName","SeverityText","Body"]}
-- Q76 task=recent filter=and,window freq=hi (checkout failed&order, NO order by)
{"query":"+(+Body:failed +Body:order)","limit":100,"params":{"minExactCount":10000},"filter":["ServiceName:\"checkout\"","Timestamp:[2025-09-23T00:00:00Z TO 2025-09-23T00:30:00Z]"],"fields":["Timestamp","ServiceName","SeverityText","Body"]}
-- Q77 task=recent filter=or,window freq=hi (error/failed/charge sev>=warn, NO order by)
{"query":"+(Body:error Body:failed Body:charge)","limit":100,"params":{"minExactCount":10000},"filter":["SeverityNumber:[13 TO *]","Timestamp:[2025-09-23T00:00:00Z TO 2025-09-23T00:30:00Z]"],"fields":["Timestamp","ServiceName","SeverityText","Body"]}
-- Q78 task=recent filter=term,window freq=hi (error 6h, NO order by)
{"query":"+(Body:error)","limit":100,"params":{"minExactCount":10000},"filter":["Timestamp:[2025-09-23T00:00:00Z TO 2025-09-23T06:00:00Z]"],"fields":["Timestamp","ServiceName","SeverityText","Body"]}
-- Q79 task=recent filter=phrase,window freq=mid (failed to place order 6h, NO order by)
{"query":"+(Body:\"failed to place order\")","limit":100,"params":{"minExactCount":10000},"filter":["Timestamp:[2025-09-23T00:00:00Z TO 2025-09-23T06:00:00Z]"],"fields":["Timestamp","ServiceName","SeverityText","Body"]}
-- Q80 task=recent filter=and,window freq=hi (payment charges, NO order by)
{"query":"+(Body:charge)","limit":100,"params":{"minExactCount":10000},"filter":["ServiceName:\"payment\"","Timestamp:[2025-09-23T00:00:00Z TO 2025-09-23T00:30:00Z]"],"fields":["Timestamp","ServiceName","SeverityText","Body"]}
-- Q81 task=recent filter=window (cart tail, NO order by, no text search)
{"query":"*:*","limit":100,"params":{"minExactCount":10000},"filter":["ServiceName:\"cart\"","Timestamp:[2025-09-23T00:00:00Z TO 2025-09-23T00:30:00Z]"],"fields":["Timestamp","ServiceName","SeverityText","Body"]}
-- Q82 task=recent filter=regexp,window freq=hi (charg.* 6h, NO order by)
{"query":"+(Body:/charg.*/)","limit":100,"params":{"minExactCount":10000},"filter":["Timestamp:[2025-09-23T00:00:00Z TO 2025-09-23T06:00:00Z]"],"fields":["Timestamp","ServiceName","SeverityText","Body"]}
-- Q83 task=recent filter=or,window freq=mid (connection/request/conversion, NO order by)
{"query":"+(Body:connection Body:request Body:conversion)","limit":100,"params":{"minExactCount":10000},"filter":["Timestamp:[2025-09-23T00:00:00Z TO 2025-09-23T00:30:00Z]"],"fields":["Timestamp","ServiceName","SeverityText","Body"]}
-- Q84 task=join filter=term freq=hi (frontend 'failed' traces that also involve payment)
{"query":"Body:failed","filter":["{!join method=topLevelDV from=TraceId to=TraceId}ServiceName:payment","TraceId:[* TO *]","ServiceName:frontend"],"limit":0,"facet":{"traces":"unique(TraceId)"}}
-- Q85 task=join filter=or freq=hi
{"query":"Body:error Body:failed","filter":["{!join method=topLevelDV from=TraceId to=TraceId}ServiceName:payment","TraceId:[* TO *]"],"limit":0,"facet":{"traces":"unique(TraceId)"}}
-- Q86 task=join filter=phrase freq=mid
{"query":"Body:\"failed to place order\"","filter":["{!join method=topLevelDV from=TraceId to=TraceId}ServiceName:payment","TraceId:[* TO *]"],"limit":0,"facet":{"traces":"unique(TraceId)"}}
-- Q87 task=join filter=regexp freq=hi
{"query":"Body:/charg.*/","filter":["{!join method=topLevelDV from=TraceId to=TraceId}ServiceName:frontend","TraceId:[* TO *]"],"limit":0,"facet":{"traces":"unique(TraceId)"}}
-- Q88 task=join filter=and freq=hi (failed&order traces that also involve cart)
{"query":"+Body:failed +Body:order","filter":["{!join method=topLevelDV from=TraceId to=TraceId}ServiceName:cart","TraceId:[* TO *]"],"limit":0,"facet":{"traces":"unique(TraceId)"}}
-- Q89 task=join filter=or freq=mid
{"query":"Body:connection Body:request","filter":["{!join method=topLevelDV from=TraceId to=TraceId}ServiceName:frontend","TraceId:[* TO *]"],"limit":0,"facet":{"traces":"unique(TraceId)"}}
-- Q90 task=join filter=and freq=hi
{"query":"+Body:charge +Body:request","filter":["{!join method=topLevelDV from=TraceId to=TraceId}ServiceName:frontend","TraceId:[* TO *]"],"limit":0,"facet":{"traces":"unique(TraceId)"}}
-- Q91 task=join filter=term freq=hi
{"query":"Body:order","filter":["{!join method=topLevelDV from=TraceId to=TraceId}ServiceName:payment","TraceId:[* TO *]"],"limit":0,"facet":{"traces":"unique(TraceId)"}}
-- Q92 task=join filter=prefix freq=hi
{"query":"Body:charg*","filter":["{!join method=topLevelDV from=TraceId to=TraceId}ServiceName:frontend","TraceId:[* TO *]"],"limit":0,"facet":{"traces":"unique(TraceId)"}}

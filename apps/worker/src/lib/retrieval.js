// Multi-signal retrieval engine
// Three signals: semantic (pgvector), keyword (FTS), category (tag overlap)
// Require ≥2 signals to agree before returning an item

// ─── Query tag inference (LLM-free) ──────────────────────
// Extract likely domain keywords from a query without calling any model

function inferQueryTags(query) {
  // Lowercase, split into words, remove stop words
  const stopWords = new Set([
    'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
    'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could',
    'should', 'may', 'might', 'can', 'shall', 'to', 'of', 'in', 'for',
    'on', 'with', 'at', 'by', 'from', 'as', 'into', 'about', 'between',
    'through', 'during', 'before', 'after', 'above', 'below', 'up', 'down',
    'out', 'off', 'over', 'under', 'again', 'further', 'then', 'once',
    'here', 'there', 'when', 'where', 'why', 'how', 'what', 'which', 'who',
    'whom', 'this', 'that', 'these', 'those', 'am', 'or', 'and', 'but',
    'if', 'not', 'no', 'nor', 'so', 'too', 'very', 'just', 'than', 'both',
    'each', 'few', 'more', 'most', 'other', 'some', 'such', 'only', 'own',
    'same', 'all', 'any', 'every', 'it', 'its', 'my', 'me', 'i', 'we',
    'our', 'you', 'your', 'he', 'she', 'they', 'them', 'his', 'her',
    'provide', 'give', 'tell', 'show', 'help', 'need', 'want', 'get',
    'make', 'find', 'know', 'think', 'good', 'best', 'better', 'great',
    'tips', 'advice', 'guide', 'learn', 'understand', 'explain',
  ]);

  const words = query
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .split(/\s+/)
    .filter(w => w.length > 2 && !stopWords.has(w));

  return words;
}

// ─── Tag overlap scoring ─────────────────────────────────

// Related terms map — handles synonyms/near-synonyms the embedding misses
const RELATED_TERMS = {
  coding: ['programming', 'software', 'code', 'development', 'engineering', 'developer'],
  programming: ['coding', 'software', 'code', 'development', 'engineering'],
  code: ['coding', 'programming', 'software', 'development'],
  software: ['coding', 'programming', 'code', 'development', 'engineering'],
  design: ['visual', 'graphic', 'ui', 'ux', 'typography', 'layout', 'aesthetic'],
  startup: ['startups', 'entrepreneurship', 'founder', 'business', 'venture'],
  startups: ['startup', 'entrepreneurship', 'founder', 'business', 'venture'],
  ai: ['artificial intelligence', 'machine learning', 'ml', 'deep learning'],
  ml: ['machine learning', 'ai', 'artificial intelligence', 'deep learning'],
  growth: ['scaling', 'exponential', 'compound', 'traction'],
};

function expandQueryTags(queryTags) {
  const expanded = new Set(queryTags);
  for (const tag of queryTags) {
    const related = RELATED_TERMS[tag];
    if (related) {
      related.forEach(r => expanded.add(r));
    }
  }
  return Array.from(expanded);
}

function computeTagOverlap(queryTags, itemTags) {
  if (!queryTags.length || !itemTags.length) return 0;

  // Expand query tags with known synonyms
  const expanded = expandQueryTags(queryTags);

  let matches = 0;
  for (const qt of expanded) {
    for (const it of itemTags) {
      // Fuzzy: check if query word appears IN the tag or vice versa
      if (it.includes(qt) || qt.includes(it)) {
        matches++;
        break;
      }
    }
  }

  // Normalize by original query tags count (not expanded)
  return Math.min(matches / queryTags.length, 1.0);
}

// ─── Candidate merging ───────────────────────────────────

function mergeCandidates(semanticHits, keywordHits) {
  const map = new Map();

  // Add semantic hits
  for (const hit of semanticHits) {
    map.set(hit.id, {
      ...hit,
      semanticScore: hit.similarity || 0,
      keywordRank: 0,
    });
  }

  // Merge keyword hits
  for (const hit of keywordHits) {
    if (map.has(hit.id)) {
      map.get(hit.id).keywordRank = hit.rank || 0.1;
    } else {
      map.set(hit.id, {
        ...hit,
        semanticScore: 0,
        keywordRank: hit.rank ?? 0.1,
      });
    }
  }

  return Array.from(map.values());
}

// ─── Main retrieval function ─────────────────────────────

export async function retrieve(query, userId, supabase, embedder, k = 3) {
  // Skip trivial messages
  if (!query || query.length < 3) return { items: [], reason: 'query too short' };
  if (/^(hi|hey|hello|thanks|thank you|ok|yes|no|sure|continue|go on|cool|great|lol|haha)\.?$/i.test(query.trim())) {
    return { items: [], reason: 'trivial message' };
  }

  // 1. Infer query domain tags (no LLM call)
  const queryTags = inferQueryTags(query);
  console.log(`[retrieve] Query tags: ${queryTags.join(', ')}`);

  // 2. Run semantic + keyword search in parallel
  const embedResult = await embedder.embed(query);
  const queryEmbedding = embedResult.embedding || embedResult;
  const embedUsage = embedResult.usage || null;
  const embeddingStr = `[${queryEmbedding.join(',')}]`;

  const [semanticResult, keywordResult] = await Promise.all([
    supabase.rpc('match_items', {
      query_embedding: embeddingStr,
      match_threshold: 0.3,   // Low threshold — cast wide net
      match_count: 20,
      p_user_id: userId,
    }),
    supabase.rpc('search_items_fts', {
      query_text: query,
      p_user_id: userId,
      match_count: 20,
    }),
  ]);

  const semanticHits = semanticResult.data || [];
  const keywordHits = keywordResult.data || [];

  console.log(`[retrieve] Semantic hits: ${semanticHits.length}, Keyword hits: ${keywordHits.length}`);

  // 3. Merge candidates
  const candidates = mergeCandidates(semanticHits, keywordHits);

  // 4. Dedup by source_url
  const seen = new Set();
  const deduped = [];
  for (const c of candidates) {
    const key = c.source_url || c.id;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(c);
  }

  // 5. Score each candidate across all three signals
  for (const item of deduped) {
    const semSignal = item.semanticScore >= 0.5 ? 1 : 0;
    const kwSignal = item.keywordRank > 0 ? 1 : 0;
    const tagOverlap = computeTagOverlap(queryTags, item.tags || []);
    const tagSignal = tagOverlap > 0 ? 1 : 0;

    item.signals = {
      semantic: item.semanticScore,
      keyword: item.keywordRank,
      tagOverlap,
    };
    item.signalCount = semSignal + kwSignal + tagSignal;

    // Weighted combined score
    item.finalScore =
      item.semanticScore * 0.5 +
      (item.keywordRank > 0 ? 0.3 : 0) +
      tagOverlap * 0.2;

    console.log(`[retrieve]   "${item.title?.slice(0, 40)}" sem=${item.semanticScore.toFixed(3)} kw=${item.keywordRank > 0 ? 'YES' : 'no'} tags=${tagOverlap.toFixed(2)} signals=${item.signalCount}`);
  }

  // 6. Filter: require ≥2 signals to agree
  const relevant = deduped.filter(c => c.signalCount >= 2);
  console.log(`[retrieve] After multi-signal filter: ${deduped.length} → ${relevant.length}`);

  // 7. Sort by combined score, take top-k
  relevant.sort((a, b) => b.finalScore - a.finalScore);
  const finalItems = relevant.slice(0, k);

  // 8. Fetch key_points for final items
  let enriched = finalItems;
  if (finalItems.length > 0) {
    const ids = finalItems.map(i => i.id);
    const { data: full } = await supabase
      .from('items')
      .select('id, key_points')
      .in('id', ids);

    const kpMap = {};
    (full || []).forEach(f => { kpMap[f.id] = f.key_points; });

    enriched = finalItems.map(i => ({
      id: i.id,
      title: i.title,
      summary: i.summary,
      key_points: kpMap[i.id] || [],
      tags: i.tags || [],
      source_url: i.source_url,
      score: i.finalScore,
      signals: i.signals,
    }));
  }

  return { items: enriched, method: 'multi_signal', usage: embedUsage ? [embedUsage] : [] };
}

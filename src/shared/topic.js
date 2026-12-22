// Built-in AI / academic topic classifier.
//
// A small linear model you can read: weighted terms found in the post, its
// links and the author's bio are summed and squashed with a logistic function
// into P(the post is about AI/ML or academic research). It runs locally with
// no model files or network requests. It is only a prior; relevance.js still
// learns your personal interests from the posts you actually reply to.
//
// The author's bio is classified separately, because for an academic or AI
// career the person you reply to matters as much as the topic of one post.
(function (root) {
  'use strict';
  const NS = (root.Clout = root.Clout || {});
  const U = NS.util;

  // [weight, kind, terms]. Matched case-insensitively on whole words;
  // "word*" also matches longer words, # stands for a number, and plurals match automatically.
  const TERMS = [
    [2.2, 'ai', ['llm', 'large language model', 'language model', 'transformer', 'fine-tune', 'fine-tuning', 'finetun*', 'pretrain*', 'pre-train*',
      'rlhf', 'rlvr', 'reward model', 'post-training', 'lora', 'qlora', 'quantiz*', 'distillation', 'mixture of experts', 'attention head',
      'self-attention', 'kv cache', 'context window', 'tokenizer', 'embeddings', 'vector database', 'retrieval-augmented', 'diffusion model',
      'neural net*', 'deep learning', 'machine learning', 'reinforcement learning', 'backprop*', 'gradient descent', 'interpretability',
      'mech interp', 'mechanistic', 'sparse autoencoder', 'ai safety', 'ai alignment', 'jailbreak*', 'prompt injection', 'scaling law',
      'chain-of-thought', 'chain of thought', 'reasoning model', 'test-time compute', 'inference', 'benchmark', 'evals', 'swe-bench', 'arc-agi',
      'agentic', 'ai agent', 'multi-agent', 'multimodal', 'computer vision', 'gpu', 'cuda', 'tpu', 'h100', 'b200', 'training run', 'open weights',
      'open-weight', 'model weights', 'hallucinat*', 'overfit*', 'world model', 'vibe coding', 'coding agent', 'prompt engineering',
      'post training', 'model size', 'unlearning', 'steering vector', 'linear probe', 'adversarial example', 'red-teaming', 'red teaming',
      'inference provider', 'rtx 5090', '5090', '4090', 'subagent', 'softmax', '#b model', '#b parameter', 'token limit',
      '机器学习', '深度学习', '大模型', '语言模型', '機械学習', '深層学習', '머신러닝', '딥러닝', 'maschinelles lernen', 'aprendizaje automático',
      'apprentissage automatique', 'sprachmodell*']],
    [2.0, 'ai', ['openai', 'anthropic', 'deepmind', 'google deepmind', 'meta ai', 'xai', 'mistral', 'hugging face', 'huggingface', 'nvidia',
      'claude', 'chatgpt', 'gpt', 'gpt-*', 'gemini', 'llama', 'qwen', 'deepseek', 'grok', 'codex', 'copilot', 'pytorch', 'vllm', 'kaggle',
      'allen ai', 'sakana', 'cohere', 'perplexity', 'midjourney', 'stable diffusion', 'sora', 'kimi', 'moonshot']],
    [1.2, 'ai', ['ai', 'artificial intelligence', '人工智能', '人工知能', '인공지능', 'künstliche intelligenz', 'inteligencia artificial',
      'intelligence artificielle', 'model', 'agent', 'prompt', 'dataset', 'algorithm*', 'compute', 'robotics', 'chatbot',
      'automation', 'neuron*', 'cognitive', 'cognition', 'sycophan*', 'reasoning', 'token', 'prompting', 'slop', 'neural',
      'eval', 'training data', 'synthetic data', 'ai-generated', 'parameters', 'activation*', 'latent*', 'logit*', 'gradient*',
      'generaliz*', 'memoriz*', 'probing', 'layers']],
    [1.8, 'academic', ['arxiv', 'preprint', 'peer review', 'reviewer 2', 'neurips', 'icml', 'iclr', 'emnlp', 'naacl', 'cvpr', 'iccv',
      'eccv', 'aaai', 'ijcai', 'colm', 'kdd', 'usenix', 'camera-ready', 'camera ready', 'rebuttal', 'openreview', 'phd', 'ph.d', 'postdoc*',
      'dissertation', 'thesis', 'grad school', 'graduate student', 'tenure', 'tenure-track', 'citation', 'h-index', 'google scholar',
      'ablation', 'theorem', 'lemma', 'lit review', 'literature review', 'accepted at', 'poster session', 'first author', 'co-author',
      'computer science', 'p=np', 'travel grant', 'lab mate', 'labmate']],
    [1.0, 'academic', ['paper', 'research*', 'lab', 'professor', 'student', 'study', 'studies', 'experiment*', 'hypothes*', 'conference',
      'workshop', 'academi*', 'university', 'scientist', 'science', 'math', 'mathematics', 'statistic*', 'quantum', 'physics', 'advisor',
      'faculty', 'journal', 'publication', 'proof']],
    // Not "crypto*" or "democrat*": those also match "cryptography" and "democratizing".
    [-1.4, 'off', ['memecoin', 'airdrop', 'nft', 'crypto', 'cryptocurrenc*', 'bitcoin', 'btc', 'solana', 'presale', 'giveaway', 'nba', 'nfl',
      'touchdown', 'playoff', 'super bowl', 'onlyfans', 'election', 'democrat', 'democratic', 'republican*', 'maga', 'senator', 'horoscope',
      'zodiac']],
  ];
  // Everyday phrases that contain one of the words above but have nothing to do with it.
  const NOT_EVIDENCE = ['claude monet', 'claude debussy', 'jean-claude', 'claude giroux', 'transformers movie', 'transformers film',
    'transformers toy', 'transformers one', 'power transformer', 'llama farm', 'llama wool', 'pet llama', 'gemini season', 'gemini rising',
    'gemini moon', 'gemini sun', 'gemini man', 'paper towel', 'paper bag', 'paper cup', 'paper plate', 'paper cut', 'toilet paper',
    'wrapping paper', 'lab result', 'lab work', 'blood work', 'role model', 'fashion model', 'business model', 'model train', 'model agency',
    'estate agent', 'travel agent', 'free agent', 'insurance agent', 'secret agent', 'student loan', 'chocolate lab', 'science fiction'];
  // Acronyms and names that are ordinary words in lower case ("rag", "moe", "cot") or
  // people's names ("Jax"), so they only count when written in capitals.
  const ACRONYMS = [
    [2.2, 'ai', ['RAG', 'MoE', 'SFT', 'DPO', 'GRPO', 'PPO', 'CoT', 'MCP', 'VLM', 'NLP', 'AGI', 'ASI', 'RL', 'JAX']],
    [1.2, 'ai', ['ML']],
    [1.8, 'academic', ['ACL']],
  ];
  const DOMAINS = [
    [2.5, 'academic', ['arxiv.org', 'openreview.net', 'aclanthology.org', 'semanticscholar.org', 'scholar.google.com', 'proceedings.neurips.cc',
      'proceedings.mlr.press', 'dl.acm.org', 'ieeexplore.ieee.org', 'biorxiv.org', 'ssrn.com', 'nature.com', 'science.org', 'alphaxiv.org']],
    [2.2, 'ai', ['huggingface.co', 'paperswithcode.com', 'github.com', 'kaggle.com', 'openai.com', 'anthropic.com', 'deepmind.google',
      'ai.meta.com', 'x.ai', 'mistral.ai', 'lmarena.ai', 'wandb.ai', 'colab.research.google.com']],
  ];
  // Bio phrases that place the author at an AI lab ("@AnthropicAI", "research at
  // OpenAI", "ex-DeepMind").
  const LABS = 'openai|anthropic(?:ai)?|google ?deepmind|deepmind|meta ?ai|meta fair|metafair|xai|mistral(?:ai)?|hugging ?face|' +
    'nvidia(?: research)?|nvidiaai|allen_?ai|ai2|microsoft research|msftresearch|google research|googleai|cohere|sakana(?:ai)?(?:labs)?|' +
    'thinking machines|safe superintelligence|perplexity(?:_ai)?|scale ?ai|apple mlr|amazon agi|databricks|together ?ai';
  // "AI at Meta" (handle @AIatMeta) already says "at", so it needs nothing in front.
  const LAB_RE = new RegExp(`(?:@\\s?|\\b(?:at|ex-|formerly|prev(?:iously)?\\.?)\\s*@?)(${LABS})\\b|\\b(ai ?at ?meta)\\b`, 'i');
  // Research job titles (PhD, postdoc, professor, research scientist, ML engineer, ...).
  // Ends in (?!\w), not \b, so "Prof." and "Ph.D." match before a space.
  const RESEARCH_BIO_RE = /\b(ph\.?d\.?|phd (?:student|candidate)|postdoc|professor|prof\.|asst\.? prof|assistant professor|associate professor|lecturer|researcher|research scientist|research engineer|scientist|grad student|doctoral|faculty|lab at|ml engineer|ai engineer)(?!\w)/i;
  // "University"/"college", or a well-known research university or institute (MIT, Mila, ...).
  // "Université"/"Università" end in a non-ASCII letter, so they need a Unicode-aware boundary.
  const UNIVERSITY_RE = /\b(?:universit[äéà]t?(?![\p{L}\p{N}_])|(?:university|institute of technology|college|stanford|cmu|carnegie mellon|berkeley|harvard|princeton|oxford|cambridge|mila|eth zurich|epfl|toronto|nyu|tsinghua|caltech|uiuc|texas a&m|ut austin|georgia tech|cornell|columbia|ucla|ucsd|imperial)\b)/iu;
  // Acronyms that are ordinary words in lower case (German "mit", Dutch "uw",
  // Malay "tamu"), so they only count when written in capitals.
  const UNIVERSITY_ACRONYM_RE = /\b(?:MIT|UW|TAMU)\b/;

  const BIAS = -2.0; // no evidence: P ≈ 0.12
  const KIND_CAP = { ai: 4.5, academic: 4, off: -3 };
  const sigmoid = (z) => 1 / (1 + Math.exp(-z));

  function compile(groups, flags) {
    return groups.map(([w, kind, list]) => {
      // Longest first, or "gpt" would always win over "gpt-*" ("gpt-4o"). One
      // capture group per term, so a match can be traced back to its term.
      const terms = list.slice().sort((a, b) => b.replace(/\*$/, '').length - a.replace(/\*$/, '').length);
      const alts = terms.map((t) => '(' + (t.endsWith('*') ? U.escapeRe(t.slice(0, -1)) + '[\\p{L}\\p{N}_-]*'
        : U.escapeRe(t).replace('#', '\\d+(?:\\.\\d+)?') + '(?:s|es)?') + ')');
      return { w, kind, terms, re: new RegExp(U.WORD_START + '(?:' + alts.join('|') + ')' + U.WORD_END, flags) };
    });
  }
  // Strongest groups first. Each match blanks its span, so "ai agents" counts
  // once instead of also counting as "ai" and "agents".
  const GROUPS = [...compile(TERMS, 'giu'), ...compile(ACRONYMS, 'gu')].sort((a, b) => Math.abs(b.w) - Math.abs(a.w));
  const NOT_EVIDENCE_RE = compile([[0, null, NOT_EVIDENCE]], 'giu')[0].re;

  /** Sum term weights by kind; each distinct term counts once. */
  function evidence(text, domains) {
    const sums = { ai: 0, academic: 0, off: 0 };
    const hits = [];
    const seen = new Set();
    // key: the configured term ("agent" for "agents" too); term: the text shown.
    const add = (w, kind, key, term) => {
      if (seen.has(key)) return;
      seen.add(key);
      sums[kind] += w;
      hits.push({ term, w, kind });
    };
    let rest = String(text || '').replace(NOT_EVIDENCE_RE, (m) => ' '.repeat(m.length));
    for (const { w, kind, terms, re } of GROUPS) {
      re.lastIndex = 0;
      rest = rest.replace(re, (m, ...groups) => {
        add(w, kind, terms[groups.findIndex((g) => g !== undefined)], m.toLowerCase());
        return ' '.repeat(m.length);
      });
    }
    for (const d of domains || []) {
      const host = String(d).toLowerCase().replace(/^www\./, '');
      for (const [w, kind, list] of DOMAINS) {
        if (list.some((x) => host === x || host.endsWith('.' + x))) { add(w, kind, host, host); break; }
      }
    }
    return { sums, hits };
  }

  function combine({ sums, hits }) {
    const ai = Math.min(sums.ai, KIND_CAP.ai);
    const academic = Math.min(sums.academic, KIND_CAP.academic);
    const z = BIAS + ai + academic + Math.max(sums.off, KIND_CAP.off);
    // 'ai+academic' needs a strong term (or two weak ones) of each kind; otherwise
    // the larger sum wins, and null means no AI or academic evidence at all.
    let kind;
    if (ai >= 1.6 && academic >= 1.6) kind = 'ai+academic';
    else if (ai >= academic) kind = ai > 0 ? 'ai' : null;
    else kind = 'academic';
    hits.sort((a, b) => b.w - a.w);
    return { p: sigmoid(z), kind, hits: hits.filter((h) => h.w > 0).map((h) => h.term) };
  }

  /** How likely the post is about AI/ML or academic research, from its text and links. */
  function classifyText(text, domains) {
    return combine(evidence(text, domains));
  }

  /**
   * What kind of account the author is, from the bio.
   * tier: 'lab' (works at an AI lab) | 'research' (researcher/academic) | 'ai' (AI-focused) | null
   */
  function classifyAuthor(bio) {
    if (!bio) return { tier: null, label: null, p: null };
    const lab = LAB_RE.exec(bio);
    if (lab) return { tier: 'lab', label: lab[1] || lab[2], p: 1 };
    // A research title, or a university plus "student", "lab" or "research".
    // `research` is a match array (its [1] becomes the label) or falsy.
    const atUniversity = UNIVERSITY_RE.test(bio) || UNIVERSITY_ACRONYM_RE.test(bio);
    const title = RESEARCH_BIO_RE.exec(bio);
    const universityRole = atUniversity && /\b(student|lab|research)\b/i.exec(bio);
    const research = title || universityRole;
    const t = combine(evidence(bio));
    if (research && (t.p >= 0.3 || atUniversity)) return { tier: 'research', label: research[1], p: t.p };
    if (t.p >= 0.5 && t.kind !== 'academic') return { tier: 'ai', label: t.hits[0] || 'AI', p: t.p };
    return { tier: null, label: null, p: t.p };
  }

  /** Classify a post record from parser.js / dom.js. */
  function classify(t) {
    const post = classifyText(t.text || '', t.linkDomains);
    return { ...post, author: classifyAuthor(t.bio || '') };
  }

  NS.topic = { classify, classifyText, classifyAuthor };
  if (typeof module === 'object' && module.exports) module.exports = NS.topic;
})(typeof globalThis !== 'undefined' ? globalThis : this);

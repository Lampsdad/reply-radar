const test = require('node:test');
const assert = require('node:assert/strict');
const { topic, scoring, settings, parser } = require('./load');
const F = require('./fixtures');

const NOW = Date.UTC(2026, 9, 24, 12, 0, 0);

test('classifies AI and academic posts above off-topic ones', () => {
  const on = [
    'New paper on arXiv: sparse autoencoders find monosemantic features in Claude',
    'We fine-tuned a 7B model with GRPO and the evals barely moved',
    'Reviewer 2 asked for three more ablations before the camera-ready deadline',
    'LLMs are just next token predictors',
  ];
  const off = ['Who wins the Super Bowl this year?', 'Ong we will pass the fundamentals', 'Bitcoin to 200k, AI agents trading memecoins'];
  for (const s of on) assert.ok(topic.classifyText(s).p >= 0.5, s);
  for (const s of off) assert.ok(topic.classifyText(s).p < 0.25, s);
  assert.equal(topic.classifyText('Reviewer 2 asked for more ablations').kind, 'academic');
  assert.equal(topic.classifyText('New paper on arXiv about transformers').kind, 'ai+academic');
});

test('acronyms only count in capitals, and overlapping terms count once', () => {
  assert.ok(topic.classifyText('We use RAG with GRPO').p > 0.8);
  assert.ok(topic.classifyText('my rag is dirty, the cot is new').p < 0.2);
  assert.deepEqual(topic.classifyText('AI agents').hits, ['ai agents']);
});

test('links to papers and model hubs count as evidence', () => {
  assert.ok(topic.classifyText('look at this', ['arxiv.org']).p > 0.5);
  assert.ok(topic.classifyText('look at this', ['www.huggingface.co']).p > 0.5);
  assert.ok(topic.classifyText('look at this', ['example.com']).p < 0.2);
  const t = F.tweet({ id: F.idAt(NOW), author: F.user({ handle: 'a' }) });
  t.legacy.entities.urls = [{ expanded_url: 'https://arxiv.org/abs/2601.00001' }, { expanded_url: 'https://x.com/a/status/1' }];
  assert.deepEqual(parser.extract(F.timeline([F.entry(t)])).tweets[0].linkDomains, ['arxiv.org']);
});

test('classifies authors by bio', () => {
  assert.deepEqual(topic.classifyAuthor('Research scientist @AnthropicAI. Interpretability.').tier, 'lab');
  assert.equal(topic.classifyAuthor('ex-OpenAI, now building').label, 'OpenAI');
  assert.equal(topic.classifyAuthor('PhD student @ Stanford NLP').tier, 'research');
  assert.equal(topic.classifyAuthor('Assistant professor of CS at Texas A&M').tier, 'research');
  assert.equal(topic.classifyAuthor('Building AI agents. Founder.').tier, 'ai');
  assert.equal(topic.classifyAuthor('AI news daily 🚀 follow for updates').tier, null);
  assert.equal(topic.classifyAuthor('Dad, golfer, Cowboys fan').tier, null);
  assert.equal(topic.classifyAuthor('').tier, null);
});

function post(over = {}) {
  const createdAt = NOW - 20 * 60000;
  return {
    id: F.idAt(createdAt), source: 'gql', authorId: '1', handle: 'author', followers: 50000, verified: false, bio: '',
    youFollow: false, followsYou: false, createdAt, capturedAt: NOW, text: 'Interesting thought about building products',
    lang: 'en', likes: 100, retweets: 10, replies: 10, quotes: 0, views: 8000, hasMedia: false, promoted: false,
    replyLimited: false, replyPolicy: null, ...over,
  };
}
function score(p, S = {}) {
  const s = settings.normalize({ myHandle: 'DemoUser', ...S });
  return scoring.scoreTweet(p, { settings: s, me: settings.effectiveMe(s, { handleL: 'demouser', followers: 800 }), now: NOW, models: null, authorStats: {}, replied: new Set(), feedback: {} });
}
const mod = (r, re) => r.factors.find((f) => re.test(f.label));

test('the AI and research topic is opt-in: off by default', () => {
  assert.equal(settings.DEFAULTS.topicFocus, 'off');
  assert.equal(settings.normalize({ topicFocus: 'bogus' }).topicFocus, 'off');
  const r = score(post({ text: 'New paper on arXiv: sparse autoencoders find monosemantic features in Claude', bio: 'Member of technical staff @OpenAI' }));
  assert.equal(mod(r, /AI research post/), undefined);
  assert.equal(mod(r, /AI lab/), undefined);
  assert.equal(r.snapshot.topic, null);
  assert.ok(!r.flags.some((f) => f.id === 'topic' || f.id === 'researcher'));
});

test('scoring boosts AI/academic posts and researcher authors', () => {
  const on = { topicFocus: 'boost' };
  const ai = score(post({ text: 'New paper on arXiv: sparse autoencoders find monosemantic features in Claude' }), on);
  const plain = score(post(), on);
  assert.ok(ai.score > plain.score);
  assert.ok(mod(ai, /AI research post/).mult > 1.7);
  assert.equal(ai.snapshot.niche, 1);
  assert.equal(plain.snapshot.niche, 0);
  assert.ok(ai.flags.some((f) => f.id === 'topic'));

  const lab = score(post({ bio: 'Member of technical staff @OpenAI' }), on);
  assert.equal(mod(lab, /AI lab/).mult, 1.4);
  assert.ok(lab.flags.some((f) => f.id === 'researcher'));
  assert.equal(lab.snapshot.authorTier, 'lab');

  const off = score(post(), { topicFocus: 'off' });
  assert.equal(off.snapshot.niche, null);
  assert.equal(off.snapshot.topic, null);
});

test('strict focus buries off-topic posts unless the author is a researcher', () => {
  const sports = post({ text: 'Who wins the Super Bowl this year?' });
  assert.equal(mod(score(sports, { topicFocus: 'strict' }), /Off-topic/).mult, 0.3);
  assert.equal(mod(score(sports), /Off-topic/), undefined);
  assert.equal(mod(score({ ...sports, bio: 'PhD student in ML at CMU' }, { topicFocus: 'strict' }), /Off-topic/), undefined);
});

test('niche keywords take precedence over the classifier', () => {
  const r = score(post({ text: 'Our LLM benchmark results' }), { nicheKeywords: ['benchmark'], topicFocus: 'boost' });
  assert.ok(mod(r, /On-niche/));
  assert.equal(mod(r, /AI\/ML post/), undefined);
  // An on-topic post isn't penalised as off-niche in strict niche mode.
  const s = score(post({ text: 'Our LLM evals and transformer ablations' }), { nicheKeywords: ['robotics'], nicheMode: 'strict', topicFocus: 'boost' });
  assert.equal(mod(s, /Off-niche/), undefined);
  assert.ok(mod(s, /post \(/));
});

test('off-topic wildcards do not swallow AI and academic words', () => {
  // "democrat*" used to match "democratizing" and "crypto*" "cryptography",
  // and the off group ran first and blanked them.
  assert.equal(topic.classifyText('Hugging Face is democratizing AI').p, topic.classifyText('Hugging Face is AI').p);
  assert.equal(topic.classifyText('New cryptography paper explains why').p, topic.classifyText('New paper explains why').p);
  assert.equal(topic.classifyText('Cryptographic proofs and the democratization of research').p, topic.classifyText('proofs and the of research').p);
  // The crypto and party-politics forms still count against.
  const none = topic.classifyText('is back').p;
  for (const s of ['crypto', 'Cryptos', 'cryptocurrency', 'cryptocurrencies', 'crypto-twitter', 'democrat', 'Democrats', 'democratic']) {
    assert.ok(topic.classifyText(`${s} is back`).p < none, s);
  }
});

test('each configured term counts once, singular and plural alike', () => {
  for (const [one, both] of [['agent', 'agent and agents'], ['model', 'One model, more models'], ['paper', 'paper and papers']]) {
    const r = topic.classifyText(both);
    assert.equal(r.p, topic.classifyText(one).p, both);
    assert.equal(r.hits.length, 1, both);
  }
  assert.ok(topic.classifyText('Every real estate agent knows other agents are the competition').p < 0.5);
});

test('longer listed terms win over their own prefixes', () => {
  assert.deepEqual(topic.classifyText('GPT-4o is out').hits, ['gpt-4o']);
  assert.deepEqual(topic.classifyText('AI-generated slop').hits.sort(), ['ai-generated', 'slop']);
  assert.deepEqual(topic.classifyText('Tenure-track jobs').hits, ['tenure-track']);
  assert.deepEqual(topic.classifyText('Looking for an inference provider').hits, ['inference provider']);
});

test('author bios: university names with accents, "Prof." and "Ph.D."', () => {
  for (const bio of ['Student at Université Laval', 'Studente, Università di Bologna, research', 'Student, Universität Wien']) {
    assert.equal(topic.classifyAuthor(bio).tier, 'research', bio);
  }
  assert.equal(topic.classifyAuthor('Prof. at Stanford').tier, 'research');
  assert.equal(topic.classifyAuthor('Prof. at Stanford').label, 'Prof.');
  assert.equal(topic.classifyAuthor('Ph.D. in physics').label, 'Ph.D.');
  assert.equal(topic.classifyAuthor('PhDs are overrated, golf is not').tier, null);
});

test('author bios: ambiguous university acronyms only count in capitals', () => {
  // German "mit" (with), Dutch "uw" (your), Malay/Indonesian "tamu" (guest).
  for (const bio of ['Ich arbeite mit Daten. Student.', 'Uw partner in market research', 'Student, sering jadi tamu']) {
    assert.equal(topic.classifyAuthor(bio).tier, null, bio);
  }
  for (const bio of ['Student at MIT', 'Undergrad at UW, robotics lab', 'Student at TAMU', 'grad student @ cmu', 'student at ucla']) {
    assert.equal(topic.classifyAuthor(bio).tier, 'research', bio);
  }
});

test('author bios: "AI at Meta" and @AIatMeta are a lab', () => {
  assert.deepEqual(topic.classifyAuthor('Software engineer, AI at Meta'), { tier: 'lab', label: 'AI at Meta', p: 1 });
  assert.equal(topic.classifyAuthor('Research @AIatMeta').tier, 'lab');
  assert.equal(topic.classifyAuthor('ex-AI at Meta, now building').label, 'AI at Meta');
  assert.notEqual(topic.classifyAuthor('Using AI at metabolomics core facility').tier, 'lab');
  assert.notEqual(topic.classifyAuthor('Writing about AI and Meta').tier, 'lab');
});

test('everyday phrases with an AI word in them are not evidence', () => {
  for (const s of ['Claude Monet painted water lilies', 'The Transformers movie was fun', 'My llama farm is growing', 'Jax at the park today',
    'The lab results are in and the student is fine', 'A paper towel holds more than you think', 'Our business model is broken']) {
    assert.ok(topic.classifyText(s).p < 0.4, `${s} ${topic.classifyText(s).p}`);
  }
  assert.ok(topic.classifyText('The Transformers movie was fun, but the LLM benchmark was better').p > 0.5);
});

test('model sizes, softmax and AI terms in other languages count', () => {
  for (const s of ['We trained a 7B model from scratch', 'A 1.5b parameter model on a phone', 'Softmax temperature explained', 'JAX in 100 lines',
    '大模型正在改变世界', '我用Claude写代码', 'Wir trainieren ein Sprachmodell']) {
    assert.ok(topic.classifyText(s).p >= 0.5, `${s} ${topic.classifyText(s).p}`);
  }
});

test('a post that just counts as on-topic gets some of the boost', () => {
  const r = score(post({ text: 'Claude wrote my whole test suite' }), { topicFocus: 'boost' });
  const m = mod(r, /AI\/ML post/).mult;
  assert.ok(m > 1.1 && m < 1.3, `×${m}`);
  const sure = score(post({ text: 'New LLM benchmark: transformer attention head ablations on arXiv' }), { topicFocus: 'boost' });
  assert.ok(Math.abs(mod(sure, /post/).mult - 1.8) < 0.01);
});

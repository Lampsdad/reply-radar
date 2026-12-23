// Loads the browser modules into Node in the same order as the manifest.
require('../src/shared/util.js');
require('../src/shared/settings.js');
require('../src/shared/parser.js');
require('../src/shared/curves.js');
require('../src/shared/field.js');
require('../src/shared/weights.js');
require('../src/shared/relevance.js');
require('../src/shared/topic.js');
require('../src/shared/coach.js');
require('../src/shared/reach.js');
require('../src/shared/scoring.js');
require('../src/shared/learn.js');
require('../src/shared/edits.js');
require('../src/shared/data.js');

module.exports = globalThis.Clout;

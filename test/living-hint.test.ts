import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelRequest } from '../src/adapters/model.ts';
import { questionText } from '../src/adapters/subscription-shared.ts';
import { sceneGuide } from '../src/scene/guide.ts';
import { livingHint, namesLiving } from '../src/scene/living.ts';
import { realModelHint } from '../src/scene/models.ts';

const request = (question: string): ModelRequest => ({
  question,
  screenshot: { mime: 'image/png', base64: 'AAAA', width: 1280, height: 720 },
  thread: [],
  schema: {},
});

test('a question that names a living thing (whole words, singular or plural, any case) is told how to write its parts', () => {
  for (const q of ['How does the hand grip?', 'what are the parts of a fish', 'How do LUNGS work?', 'Why are leaves green?', 'what is inside a peach', 'explain the plant cell', 'how do kidneys filter blood', 'How does the eye focus?', 'what do cherries grow from', 'how does a tree grow', 'what is inside a leaf', 'show me the bones of the hand']) {
    const hint = livingHint(q) ?? '';
    assert.match(hint, /^If you build a living thing from shapes/, q);
    assert.match(hint, /a living material \(skin, muscle, organ/, q);
    assert.match(hint, /overlap what it grows from/, q);
    assert.match(hint, /never a ball/, q);
    assert.match(hint, /get its outline right first/, q);
    assert.match(hint, /never costs the outside a part/, q);
    assert.match(hint, /a point at each joint/, q);
    assert.match(hint, /A human palm or sole is an extrude of its true outline/, q);
    assert.match(hint, /fur, feathers and the shell of an insect are skin/, q);
  }
});

test('the hint tells how a thumb differs from a finger: two stretches, shorter and thicker, low by the wrist, out and forward, with its own fleshy root', () => {
  const hint = livingHint('How does my hand bend its fingers? Show me a 3D hand.') ?? '';
  assert.match(hint, /a short thick thumb/);
  assert.match(hint, /a finger or toe is three stretches \(four points\)/);
  assert.match(hint, /a thumb or big toe is two \(three points\)/);
  assert.match(hint, /about two thirds as long as the fingers and a quarter thicker/);
  assert.match(hint, /starts inside the lower side of the palm, near the wrist/);
  assert.match(hint, /out and toward the viewer \(give its points a z\), never up beside the fingers/);
  assert.match(hint, /fleshy ball is its own broad, low blob that overlaps both the palm and the thumb/);
});

test('the hint tells how a palm and its fingers differ from a block and rods: an outline that narrows to the wrist, at most a low mound, a row of knuckle rises, tapered and swollen fingers that fan and differ in length', () => {
  const hint = livingHint('How does my hand bend its fingers? Show me a 3D hand.') ?? '';
  assert.match(hint, /about a third as thick as it is wide, a little thicker at the heel and at the root of the thumb/);
  assert.match(hint, /the forearm is rounder, about half as thick as it is wide/);
  assert.match(hint, /broad across the knuckles and narrows to the wrist/);
  assert.match(hint, /the wrist and forearm run on from it as outlines of their own in the same plane/);
  assert.match(hint, /the palm is a smooth pad, and any other mound \(the heel of the little finger\) is at most a broad, low blob sunk into it/);
  assert.match(hint, /or left out, never a round bump/);
  assert.match(hint, /a gentle row of four low rounded rises, never a band across the hand/);
  assert.match(hint, /thinner toward its tip with a slight swelling at each joint \(swell\)/);
  assert.match(hint, /fingers and toes fan a little toward their tips; legs and tails do not/);
  assert.match(hint, /middle finger longest, about as long as the palm/);
  assert.match(hint, /little finger shortest and thinnest/);
  assert.doesNotMatch(hint, /ridge/);
});

test('paw questions describe a central pad, separate toe beans, species-appropriate claws, and a leg join', () => {
  for (const q of ['Show me a dog paw.', 'How does a cat paw join its leg?']) {
    const hint = livingHint(q) ?? '';
    assert.match(hint, /broad central pad/);
    assert.match(hint, /separate rounded toe beans/);
    assert.match(hint, /small pointed claws only where its species has them/);
    assert.match(hint, /overlap the pad into a distinct wrist or ankle within the leg/);
    assert.match(hint, /never a blob or slab/);
  }
});

test('human foot questions activate the sole, ankle, and lower-leg guidance', () => {
  const question = 'Show me a human foot.';
  const hint = livingHint(question) ?? '';
  assert.equal(namesLiving(question), true);
  assert.match(hint, /On a human foot, continue the sole through the ankle into the lower leg/);
  assert.match(hint, /a sole is broad at the ball and narrow at the heel/);
  assert.equal(hint.match(/broad at the ball and narrow at the heel/g)?.length, 1);
});

test('plural feet activate the living hint', () => {
  const question = 'Show me human feet.';
  assert.equal(namesLiving(question), true);
  assert.match(livingHint(question) ?? '', /living thing from shapes/);
});

for (const question of [
  'a foot of snow',
  'how long is a foot in cm',
  'how many feet in a mile',
  'she is 6 feet tall',
  '10 feet of rope',
  'a foot of rain',
  'a foot in cm',
  'inches in a foot',
]) {
  test(`a foot used as a measure does not activate the hint: ${question}`, () => {
    assert.equal(namesLiving(question), false);
    assert.equal(livingHint(question), undefined);
  });
}

test('an anatomical dog foot still activates the living hint', () => {
  const question = "Show me a dog's foot.";
  assert.equal(namesLiving(question), true);
  assert.match(livingHint(question) ?? '', /living thing from shapes/);
});

test('a question that names none is told nothing: no substring matches, and words that mostly mean something else are not in the list', () => {
  for (const q of ['how do gears work', 'what is a planet', 'where is the door handle', 'open the catalogue', 'what is a leaflet', 'my mouse is not working', 'how do I change the body text', 'what is a root directory', 'how does a nut and bolt hold', 'is this a virus', '']) {
    assert.equal(namesLiving(q), false, q);
    assert.equal(livingHint(q), undefined, q);
  }
});

test('a living word used of something else (a tree of decisions, a leaf node, the other hand), or beside a word of software, draws no hint', () => {
  for (const q of ['how does a decision tree split', 'what is a leaf node in a binary tree', 'show the file tree', 'what is a kubernetes pod', 'on the other hand, why is this slow', 'what does the cat command do', 'skin this app theme', 'what is the hand tool in photoshop', 'how does a spider crawler index pages', 'what is a random seed', 'how does a power plant make electricity', 'what is this heart icon for', 'how does a pipe organ work', 'what is hip hop', 'what does the ant build tool do', 'explain the family tree']) {
    assert.equal(namesLiving(q), false, q);
  }
});

test('the hint goes beside the question, ahead of it; never when a real model of the thing is offered, and never into the guide', () => {
  const text = questionText(request('how does the hand grip?'));
  const at = text.indexOf('If you build a living thing from shapes');
  assert.ok(at >= 0 && at < text.indexOf('transcribed from speech'));
  assert.ok(!questionText(request('explain gears')).includes('living thing from shapes'));
  assert.ok(realModelHint('explain the heart') !== undefined && namesLiving('explain the heart'), 'the heart is living and has a real model');
  assert.ok(!questionText(request('explain the heart')).includes('living thing from shapes'), 'the real model is the better answer: one hint, not two');
  assert.ok(!sceneGuide.includes('living thing from shapes'));
});

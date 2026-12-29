import test from 'node:test';
import assert from 'node:assert/strict';
import { didResolutionChange, parseAndValidateStory } from './storyValidator';
import { CONTOH_CERITA } from '../data/sampleStory';

test('parseAndValidateStory accepts valid sample story JSON', () => {
  const result = parseAndValidateStory(JSON.stringify(CONTOH_CERITA, null, 2));
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.story.fps, 24);
    assert.equal(result.story.shots.length, 5);
  }
});

test('parseAndValidateStory reports empty input cleanly', () => {
  const result = parseAndValidateStory('   ');
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.match(result.error.location, /Baris 1/);
  }
});

test('parseAndValidateStory reports line and column for invalid JSON syntax', () => {
  const broken = `{
  "fps": 24,
  "shots": [
    { "angle": "drone", "durasi": 2, }
  ]
}`;
  const result = parseAndValidateStory(broken);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.match(result.error.message, /Sintaks JSON/);
    assert.ok(result.error.location.length > 0);
  }
});

test('parseAndValidateStory rejects unknown camera angle with path', () => {
  const badAngle = JSON.stringify({
    fps: 24,
    shots: [{ angle: 'terbang', durasi: 2 }],
  });
  const result = parseAndValidateStory(badAngle);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.match(result.error.location, /shots\[0\]\.angle/);
  }
});

test('parseAndValidateStory rejects bahu shot missing lihat actor', () => {
  const badBahu = JSON.stringify({
    fps: 24,
    shots: [
      {
        angle: 'bahu',
        durasi: 2,
        fokus: 'sari',
        aktor: { sari: { pos: [1, 1, 0] } },
      },
    ],
  });
  const result = parseAndValidateStory(badBahu);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.match(result.error.location, /shots\[0\]\.lihat/);
  }
});

test('parseAndValidateStory rejects invalid ukuran and fps', () => {
  const badSize = JSON.stringify({
    ukuran: [50, 1280],
    fps: 24,
    shots: [{ angle: 'drone', durasi: 2 }],
  });
  const resSize = parseAndValidateStory(badSize);
  assert.equal(resSize.ok, false);
  if (!resSize.ok) {
    assert.match(resSize.error.location, /ukuran/);
  }

  const badFps = JSON.stringify({
    fps: 0,
    shots: [{ angle: 'drone', durasi: 2 }],
  });
  const resFps = parseAndValidateStory(badFps);
  assert.equal(resFps.ok, false);
  if (!resFps.ok) {
    assert.match(resFps.error.location, /fps/);
  }
});

test('didResolutionChange detects width or height updates', () => {
  assert.equal(didResolutionChange([720, 1280], [720, 1280]), false);
  assert.equal(didResolutionChange([720, 1280], [540, 960]), true);
  assert.equal(didResolutionChange([720, 1280], [720, 1080]), true);
});

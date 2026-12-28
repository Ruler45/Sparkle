import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseScript } from '../src/script-revisions.js'
import { pacingContext } from '../src/runtime.js'

test('single-frame cues survive formatting, parsing, diagnostics and planning', () => {
  for (const suffix of [' `CONDITION NOT MET.`', '\n`CONDITION NOT MET.`', ' “CONDITION NOT MET.”', '\n```text\nCONDITION NOT MET.\n```', ' CONDITION NOT MET.']) {
    const content = 'For a single frame, the window flashes red:' + suffix + '\nTITLE CARD: MOONSEED'
    const parsed = parseScript(content)
    assert.deepEqual(parsed.screenText.map(cue => cue.text), ['CONDITION NOT MET.', 'MOONSEED'])
    assert.equal(parsed.screenText[0].oneFrame, true)
    assert.equal(parsed.screenText[1].oneFrame, false)
    assert.equal(parsed.diagnostics[0].code, 'FRAME_PLACEMENT_UNSPECIFIED')
    assert.deepEqual(pacingContext({ content }, {}).timingQuestions, ['CONDITION NOT MET.'])
  }
})

test('screen windows preserve line breaks and exclude dialogue and scene directions', () => {
  const parsed = parseScript('INT. SYSTEM WINDOW - NIGHT\nKai: "Warning: STOP."\nSYSTEM WINDOW:\n```\nName: Kai\nRank: ?\n```\nCUT TO: BLACK\nTITLE CARD: "GLITCH."')
  assert.deepEqual(parsed.screenText.map(cue => cue.text), ['Name: Kai\nRank: ?', 'GLITCH.'])
  assert.deepEqual(parsed.dialogue.map(line => line.text), ['Warning: STOP.'])
})

test('bare system headings and natural language windows retain their exact payload', () => {
  const parsed = parseScript('SYSTEM WINDOW\nNAME: KAI\nRANK: S\nThe system window reads "HELLO."\nTITLE CARD\nMOONSEED')
  assert.deepEqual(parsed.screenText.map(cue => cue.text), ['NAME: KAI\nRANK: S', 'HELLO.', 'MOONSEED'])
})

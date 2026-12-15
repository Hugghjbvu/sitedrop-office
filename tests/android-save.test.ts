import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveAndroidDocument, openAndroidDocument } from '../src/lib/saveOfficeAttachment.ts';

for (const mode of ['save', 'cancel', 'error']) {
  test('Android document provider ' + mode, async () => {
    const { port1, port2 } = new MessageChannel();
    const bytes = Buffer.alloc(300001);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;
    const parts: Buffer[] = [];
    port2.onmessage = ({ data }) => {
      if (data === 'abort!') return;
      if (data.startsWith('{')) {
        assert.deepEqual(JSON.parse(data), { name: 'sample.pdf', size: bytes.length, type: 'application/pdf' });
        port2.postMessage(mode === 'cancel' ? 'cancel' : 'next');
      } else if (data === 'done!') {
        assert.deepEqual(Buffer.concat(parts), bytes);
        port2.postMessage('saved');
      } else {
        parts.push(Buffer.from(data, 'base64'));
        port2.postMessage(mode === 'error' ? 'error' : 'next');
      }
    };
    try {
      const save = saveAndroidDocument(port1, new Blob([bytes], {type: 'application/pdf'}), 'sample.pdf');
      if (mode === 'error') await assert.rejects(save, /Could not save/);
      else assert.equal(await save, mode === 'save');
      assert.equal(parts.length, mode === 'save' ? 3 : mode === 'cancel' ? 0 : 1);
    } finally {
      port1.close();
      port2.close();
    }
  });
}

test('Open uses only the completed Android handle, without another download', async () => {
  const {port1, port2} = new MessageChannel();
  const id = 'a'.repeat(36);
  let saved = '';
  let result = 'opened';
  port2.onmessage = ({data}) => {
    if (data === 'done!') port2.postMessage('saved:' + id);
    else if (data === JSON.stringify({open:id})) port2.postMessage(result);
    else port2.postMessage('next');
  };
  try {
    assert.ok(await saveAndroidDocument(port1, new Blob(['x']), 'file.pdf', key => { saved = key; }));
    assert.equal(saved, id);
    for (result of ['opened', 'missing', 'unsupported']) {
      assert.equal(await openAndroidDocument(port1, saved),result);
    }
  } finally { port1.close(); port2.close(); }
});

// A small React app using the /react entry, bundled for the browser test.
import { createElement as h, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { usePdf, PdfButton } from '../../../src/react.ts';

function App() {
  const pdf = usePdf({ render: false, logWarnings: false });
  const [log, setLog] = useState('');
  return h('div', null,
    h('div', { id: 'report', ref: pdf.ref, style: { width: '800px' } },
      h('h1', null, 'React report'),
      h('p', null, 'Rendered by React and saved with usePdf.'),
      h(PdfButton, { target: '#report', filename: 'r.pdf', config: { render: false, logWarnings: false }, onDone: (r) => setLog(`button:${r.pageCount}`) }, 'Save'),
    ),
    h('button', { id: 'gen', onClick: async () => { const r = await pdf.generate(); setLog(`hook:${r.pageCount}:${r.bytes.length}`); } }, 'Generate'),
    h('output', { id: 'status' }, `${pdf.status}|${log}`),
  );
}
createRoot(document.getElementById('root')).render(h(App));

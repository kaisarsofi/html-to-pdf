// A small React app using the /react-lazy entry, bundled for the browser test.
import { createElement as h, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { usePdf } from '../../../src/react-lazy.ts';

function App() {
  const ref = useRef(null);
  const saved = usePdf({ logWarnings: false }, ref);
  const pdf = usePdf({ logWarnings: false }, ref);
  const [log, setLog] = useState('');
  const open = (to) => async () => { const r = await pdf.open(to); setLog(r ? r.url : 'null'); };
  return h('div', null,
    h('div', { id: 'report', ref, style: { width: '800px' } }, h('h1', null, 'Lazy report')),
    h('button', { id: 'download', onClick: () => saved.download('lazy.pdf') }, 'Download'),
    h('button', { id: 'open', onClick: open('/api/pdf') }, 'Open'),
    h('button', { id: 'fails', onClick: open('/api/fails') }, 'Fails'),
    h('output', { id: 'status' }, `${pdf.status}|${log}|${pdf.error ? pdf.error.message : ''}`),
  );
}
createRoot(document.getElementById('root')).render(h(App));

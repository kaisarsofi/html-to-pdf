// <PdfButton> from both React entries with no callbacks, which is how the docs use it.
import { createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { PdfButton } from '../../../src/react.ts';
import { PdfButton as LazyPdfButton } from '../../../src/react-lazy.ts';

const config = { render: false, logWarnings: false };

createRoot(document.getElementById('root')).render(
  h('div', null,
    h('div', { id: 'report', style: { width: '800px' } }, h('h1', null, 'Plain button report')),
    h(PdfButton, { id: 'eager', target: '#report', filename: 'eager.pdf', config }, 'Save'),
    h(LazyPdfButton, { id: 'lazy', target: '#report', filename: 'lazy.pdf', config }, 'Save lazily'),
  ),
);

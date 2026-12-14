import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactiveMarkdownEditor } from 'reactive-md-editor';
import { createReactHost, LocalReactiveDocument } from 'reactive-md/react';
import discountPreset from 'reactive-md-discount-selector/react';
import 'reactive-md-editor/styles.css';
import 'reactive-md/styles.css';
import { options, source } from '../quote.mjs';

const host = createReactHost({ presets: ['default', discountPreset] });
const compileOptions = { ...host.compileOptions, ...options };
const initial = source.replace(/<slider [^>]*>/, '<discount-selector bind="rate" label="Rate" state-key="quote" initial="15">');

function App() {
  const [draft, setDraft] = useState(initial);
  function download() {
    const link = document.createElement('a');
    link.download = 'selector.reactive.md';
    link.href = URL.createObjectURL(new Blob([draft], { type: 'text/markdown;charset=utf-8' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  return <>
    <button onClick={download}>Save source</button>
    {/* Author analysis can expand the editor between pointerdown and pointerup.
        Keep the live controls above that variable-height panel. */}
    <LocalReactiveDocument source={draft} documentId="selector" compileOptions={compileOptions}
      reactConfig={host.reactConfig} stableComponentKeys />
    <ReactiveMarkdownEditor documentKey="selector" ariaLabel="Source" value={draft}
      onChange={setDraft} compileOptions={compileOptions} />
  </>;
}

createRoot(document.querySelector('#root')).render(<App />);

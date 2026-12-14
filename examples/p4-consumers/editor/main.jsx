import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactiveMarkdownEditor } from 'reactive-md-editor';
import { LocalReactiveDocument } from 'reactive-md/react';
import 'reactive-md-editor/styles.css';
import 'reactive-md/styles.css';
import { options, source } from '../quote.mjs';

function Quote({ id }) {
  const key = 'quote-example:' + id;
  const [saved] = useState(() => JSON.parse(localStorage.getItem(key) ?? 'null'));
  const [draft, setDraft] = useState(saved?.source ?? source);
  const parameters = useRef(saved?.parameters);
  const [status, setStatus] = useState(saved ? 'Restored' : 'New');
  function save() {
    localStorage.setItem(key, JSON.stringify({ source: draft, parameters: parameters.current }));
    setStatus('Saved');
  }
  return <>
    <h1>Quote {id}</h1>
    <button onClick={save}>Save</button> <span role="status">{status}</span>
    <ReactiveMarkdownEditor documentKey={id} ariaLabel="Source" value={draft}
      onChange={text => { setDraft(text); setStatus('Modified'); }} compileOptions={options} />
    <section aria-label="Preview">
      <LocalReactiveDocument source={draft} documentId={id} compileOptions={options}
        initialParameters={saved?.parameters}
        onParametersChange={next => { parameters.current = next; setStatus('Modified'); }} />
    </section>
  </>;
}

function App() {
  const [id, setId] = useState('A');
  return <>
    <button onClick={() => setId('A')}>Open A</button>
    <button onClick={() => setId('B')}>Open B</button>
    <button onClick={() => setId(null)}>Close</button>
    {id && <Quote key={id} id={id} />}
  </>;
}
createRoot(document.querySelector('#root')).render(<App />);

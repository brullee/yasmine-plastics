import React, { useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { Dropzone } from '@payloadcms/ui/elements/Dropzone'
import { ClientImageCompressorProvider } from '../../src/components/payload/ClientImageCompressor'

declare global {
  interface Window { received?: string }
}

function record(via: string, files: FileList) {
  window.received = `${via}:` + Array.from(files).map(f => `${f.name}|${f.type}`).join(',')
}

// Laid out like Payload's media upload: a small box with a hidden input, plus a
// relationship-field dropzone (no input) that only shows when ?field is set.
function App() {
  const input = useRef<HTMLInputElement>(null)
  const field = location.hash === '#field'
  return (
    <ClientImageCompressorProvider>
      <main style={{ padding: 40 }}>
        <h1 id="outside">Media</h1>
        <textarea id="notes" />
        {field ? (
          <Dropzone onChange={f => record('dropzone', f)}>
            <p id="box">relationship field</p>
          </Dropzone>
        ) : (
          <Dropzone onChange={f => record('dropzone', f)}>
            <div id="box">
              <button type="button" onClick={() => input.current?.click()}>Select file</button>
              <input ref={input} type="file" hidden onChange={e => e.target.files?.length && record('input', e.target.files)} />
            </div>
          </Dropzone>
        )}
      </main>
    </ClientImageCompressorProvider>
  )
}

createRoot(document.getElementById('root')!).render(<App />)

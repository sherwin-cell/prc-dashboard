import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  // Emulator mode is for `npm run dev:emulator` only (src/firebase/emulator.js).
  // A build in that mode could be deployed by mistake, so it is refused.
  if (mode === 'emulator' && command === 'build') {
    throw new Error('Refusing to build in emulator mode: use `npm run dev:emulator` for local testing.')
  }
  return {
    plugins: [react()],
  }
})

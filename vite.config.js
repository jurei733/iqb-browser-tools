// The SQLite module resolves sqlite3.wasm relative to its own URL.
// Prebundling moves the module away from that file in development.
export default {
  optimizeDeps:{
    exclude:['@sqlite.org/sqlite-wasm'],
    entries:['index.html','tests/*.html','src/data.worker.js']
  }
};

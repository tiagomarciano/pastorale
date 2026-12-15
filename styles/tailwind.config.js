// Tema do Tailwind (cores da Pastorale). O CSS final é gerado por "npm run build:css" em public/vendor/app.css,
// a partir das classes usadas em public/index.html. Depois de mudar classes na tela, rode o build de novo.
module.exports = Object.assign({
    theme: {
      extend: {
        fontFamily: { sans: ['Inter', 'system-ui', 'Segoe UI', 'Roboto', 'sans-serif'] },
        colors: {
          euca:  { 50:'#eef4ff', 100:'#dbe6fe', 200:'#bfd2fe', 300:'#93b4fb', 400:'#5f8cf0', 500:'#3563c9', 600:'#1f4fb4', 700:'#1a3f91', 800:'#1b3673', 900:'#172b55', 950:'#0f1c38' },
          saude: { 50:'#ecfdf5', 100:'#d1fae5', 200:'#a7f3d0', 500:'#10b981', 600:'#059669', 700:'#047857', 800:'#065f46' },
          ouro:  { 100:'#fbf3d5', 400:'#d9b54a', 500:'#c9a227', 600:'#a8841c' }
        }
      }
    }
  }, { content: [require('node:path').join(__dirname, '..', 'public', 'index.html')] });

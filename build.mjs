// 배포용 묶음 다시 만들기 (js 소스를 고친 뒤 실행)
//   1) 이 폴더에서 한 번만: npm i esbuild
//   2) node build.mjs
//   3) index.html 의 app.bundle.js?v= 값을 바꿔 브라우저가 새 파일을 받게 함
// config.js 는 묶지 않고 따로 읽으므로 클라이언트 ID가 그대로 유지됩니다.
import { build } from 'esbuild';
await build({
  entryPoints: ['js/core/app.js'], outfile: 'js/core/app.bundle.js',
  bundle: true, format: 'esm', minify: true, target: 'es2020', charset: 'ascii', legalComments: 'none',
  plugins: [{ name: 'config-external', setup(b) { b.onResolve({ filter: /config\.js$/ }, () => ({ path: './config.js', external: true })); } }],
});
console.log('js/core/app.bundle.js 를 만들었습니다.');

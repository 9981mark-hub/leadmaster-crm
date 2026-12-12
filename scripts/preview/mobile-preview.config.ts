// 개발용 화면 미리보기 설정 (배포 빌드와 무관).
// 진짜 로그인 대신 scripts/preview/mockAuthContext.tsx를 끼워 넣어 로그인 뒤 화면을 그린다.
// 서버 응답은 브라우저(Playwright)에서 scripts/preview/mobile-mock-network.js로 가짜로 채운다 → 운영 DB로 요청이 나가지 않는다.
// 실행: npx vite --config scripts/preview/mobile-preview.config.ts
// 주소: http://127.0.0.1:5198/cases?app=1&role=agent   (app=1 = 안드로이드 앱 안처럼, role = owner | admin | agent)
import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const WEB = path.resolve(__dirname, '../..');
const MOCK_AUTH = path.join(WEB, 'scripts/preview/mockAuthContext.tsx');

export default defineConfig({
    root: WEB,
    base: '/',
    plugins: [react()],
    server: { port: 5198, host: '127.0.0.1', strictPort: true },
    resolve: {
        alias: [
            { find: /^(\.\.?\/)+contexts\/AuthContext$/, replacement: MOCK_AUTH },
            { find: /^\.\/AuthContext$/, replacement: MOCK_AUTH },
            { find: '@', replacement: WEB },
        ],
    },
});

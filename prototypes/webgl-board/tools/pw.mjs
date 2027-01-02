// 이 맥에 이미 있는 playwright 를 빌려 쓴다. 다른 자리면 PW=<playwright 폴더> 로 준다.
import { createRequire } from "node:module";
export const { chromium } = createRequire(import.meta.url)(process.env.PW ?? process.env.HOME + "/readcheok/node_modules/playwright");

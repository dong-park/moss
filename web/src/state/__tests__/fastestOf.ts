/**
 * 같은 일을 여러 번 재서 가장 빠른 회차(ms)를 돌려준다.
 *
 * CPU 를 나눠 쓰는 중(전체 스위트·CI 러너)에는 한 번의 측정이 스케줄러 대기를 함께 잰다.
 * 대기는 시간을 더하기만 하므로 최솟값이 이 코드의 비용에 가깝다. 중앙값은 부하에서 대기에
 * 끌려간다(memoSearchAllWalls.test.ts 와 같은 방식). 기준(16ms = 한 프레임)은 그대로 둔다.
 */
export function fastestOf(rounds: number, run: () => void): number {
  let best = Infinity;
  for (let i = 0; i < rounds; i++) {
    const t0 = performance.now();
    run();
    best = Math.min(best, performance.now() - t0);
  }
  return best;
}

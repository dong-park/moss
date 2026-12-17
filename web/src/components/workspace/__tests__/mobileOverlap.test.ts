import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
const css = (file: string) => readFileSync(`${process.cwd()}/src/components/workspace/${file}`, 'utf8');
it('leaves only the account button in the compact canvas top bar', () => {
  expect(css('WorkspaceShell.tsx')).toContain('data-compact={isCanvas && compactControls ? "true" : undefined}');
  expect(css('canvasControls.module.css')).toContain('.topBar[data-compact="true"] > [role="tablist"]');
  expect(css('canvasControls.module.css')).toContain('.topBar[data-compact="true"] [data-share-root] > :not([role="dialog"])');
});
it('marks every workspace header row (controls, canvas tabs, mobile canvas tabs) for link dialog positioning', () => {
  expect(css('WorkspaceShell.tsx').match(/\bdata-workspace-editor-header(?=\s)/g)).toHaveLength(3);
});

it('places compact dock labels inside their touch buttons', () => {
  expect(css('Dock.tsx')).toContain('data-dock-label="true"');
  expect(css('canvasControls.module.css')).toContain('.dock[data-compact="true"] [data-dock-label="true"]');
  expect(css('canvasControls.module.css')).toContain('position: static');
});

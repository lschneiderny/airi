const context = 'const ctx = canvas.getContext(\'2d\')!'
const decode = 'const image = await decode()'
const show = 'ctx.drawImage(image, 0, 0)'
const clear = 'ctx.clearRect(0, 0, 8, 8)'
const made = 'const tile = document.createElement(\'canvas\')'

/** An async function that draws on the 2D context `ctx`. */
function draw(body: string) {
  return `export async function draw(ctx: CanvasRenderingContext2D) {\n${body}\n}`
}

/** An async function that also sizes the canvas behind its context. */
function resize(body: string) {
  return `export async function draw(canvas: HTMLCanvasElement) {\n${context}\n${body}\n}`
}

/** A gap between two parts of a function that reads the context `pen` more than once. */
function reread(before: string, body: string) {
  return `export async function draw(canvas: HTMLCanvasElement) {\n${before}\n${body}\n${decode}\npen.drawImage(image, 0, 0)\n}`
}

/** The same gap on contexts that `pen` reads from a field, which code can point at the canvas `front` or `back`. */
function rereadField(before: string, between: string, after = '') {
  return `export async function draw(holder: { canvas: HTMLCanvasElement }, front: HTMLCanvasElement, back: HTMLCanvasElement) {\n${before}\nlet pen = holder.canvas.getContext('2d')!\n${between}\npen.reset()\npen = holder.canvas.getContext('2d')!\n${decode}\npen.drawImage(image, 0, 0)\n${after}\n}`
}

/** A gap on a new canvas inside a fragment, with the code that runs before and after the gap. */
function fragment(before: string, after = '', create = 'document.createDocumentFragment()') {
  return `export async function draw() {\nconst fragment = ${create}\n${made}\nfragment.append(tile)\n${before}\ntile.width = 8\n${decode}\ntile.getContext('2d')!.drawImage(image, 0, 0)\n${after}\n}`
}

/** The same gap on the 2D context or canvas that `params` declares. */
function drawTyped(params: string, body = '') {
  return `export async function draw(${params}) {\n${body}\n${clear}\n${decode}\n${show}\n}`
}

const vue = (code: string) => `<script setup lang="ts">\n${code}\n</script>\n`

/** Cases of `airi/canvas-frame` for `project-boundaries.test.ts`. */
export const canvasFrame = {
  'a visible canvas keeps its frame across a wait': {
    path: 'packages/stage-ui/src/libs/frame.ts',
    rule: 'airi/canvas-frame',
    rejected: [
      draw(`${clear}\n${decode}\n${show}`),
      draw(`${clear}\nctx.drawImage(await decode(), 0, 0)`),
      draw(`ctx.reset()\n${decode}\n${show}`),
      draw(`${clear}\nfor await (const image of frames())\n  ${show}`),
      draw(`for await (const image of frames()) {\n  ${show}\n  ${clear}\n}`),
      // A size write clears too, with any operator and through the context.
      resize(`canvas.width = 8\n${decode}\n${show}`),
      resize(`canvas.width *= 2\n${decode}\n${show}`),
      resize(`canvas.height ||= 8\n${decode}\n${show}`),
      resize(`canvas.width++\n${decode}\n${show}`),
      draw(`ctx.canvas.width = 8\n${decode}\n${show}`),
      // Only one branch waits, or only one branch draws first.
      draw(`${clear}\nif (slow)\n  await load()\nctx.fillRect(0, 0, 8, 8)`),
      draw(`${clear}\nif (cached) {\n  ctx.drawImage(cached, 0, 0)\n}\nelse {\n  ${decode}\n  ${show}\n}`),
      draw(`${clear}\ntry {\n  ${decode}\n  ${show}\n}\nfinally {\n  stop()\n}`),
      // Each round of the loop ends on an empty canvas, also when an inner loop draws before the clear.
      draw(`for (const image of images) {\n  ${show}\n  ${clear}\n}\nawait save()\nctx.fillText('saved', 0, 0)`),
      draw(`for (const row of rows) {\n  for (const image of row)\n    ${show}\n  ${clear}\n}\nawait save()\nctx.fillText('saved', 0, 0)`),
      // A second clear does not bring the lost frame back.
      resize(`canvas.width = 8\n${decode}\n${clear}\n${show}`),
      // Aliases and fields.
      draw(`const layer = ctx\n${clear}\n${decode}\nlayer.drawImage(image, 0, 0)`),
      `export class Painter {\n  private context: CanvasRenderingContext2D\n  constructor(private canvas: HTMLCanvasElement) {\n    this.context = this.canvas.getContext('2d')!\n  }\n\n  async draw() {\n    this.canvas.height -= 1\n    ${decode}\n    this.context.drawImage(image, 0, 0)\n  }\n}`,
      `export class Painter {\n  private context: CanvasRenderingContext2D\n  constructor(private canvas: HTMLCanvasElement) {\n    this.context = canvas.getContext('2d')!\n  }\n\n  async draw() {\n    this.canvas.width = 8\n    ${decode}\n    this.context.drawImage(image, 0, 0)\n  }\n}`,
      // A context that is read again from the same canvas, also through an alias, itself, and a field.
      reread('let pen = canvas.getContext(\'2d\')!', 'pen.reset()\npen = canvas.getContext(\'2d\')!'),
      reread('const same = canvas\nlet pen = canvas.getContext(\'2d\')!', 'canvas.width = 8\npen = same.getContext(\'2d\')!'),
      reread('let pen = canvas.getContext(\'2d\')!', 'canvas.width = 8\npen = pen.canvas.getContext(\'2d\')!'),
      `export class Painter {\n  private context: CanvasRenderingContext2D\n  constructor(private canvas: HTMLCanvasElement) {\n    this.context = canvas.getContext('2d')!\n  }\n\n  async draw() {\n    this.canvas.width = 8\n    this.context = this.canvas.getContext('2d')!\n    ${decode}\n    this.context.drawImage(image, 0, 0)\n  }\n}`,
      `let pen: CanvasRenderingContext2D | null\nexport async function draw() {\npen = pen!.canvas.getContext('2d')\npen!.reset()\n${decode}\npen!.drawImage(image, 0, 0)\n}`,
      // A field that keeps its canvas between the reads, also when it is written before or after them.
      rereadField('', ''),
      rereadField('holder.canvas = back', ''),
      rereadField('', '', 'holder.canvas = back'),
      rereadField('holder.canvas = front\nholder.canvas = back', ''),
      rereadField('', '', 'holder.canvas = front\nholder.canvas = back'),
      rereadField('holder.canvas = front', '', 'holder.canvas = back'),
      `export class Painter {\n  private canvas!: HTMLCanvasElement\n  private context!: CanvasRenderingContext2D\n  attach(canvas: HTMLCanvasElement) {\n    this.canvas = canvas\n    this.context = this.canvas.getContext('2d')!\n  }\n\n  async draw(next: HTMLCanvasElement) {\n    this.context.reset()\n    this.context = this.canvas.getContext('2d')!\n    ${decode}\n    this.context.drawImage(image, 0, 0)\n    this.canvas = next\n  }\n}`,
      `export class Painter {\n  private context: CanvasRenderingContext2D\n  private canvas: HTMLCanvasElement\n  constructor(canvas: HTMLCanvasElement) {\n    this.context = canvas.getContext('2d')!\n    this.canvas = canvas\n  }\n\n  async draw() {\n    this.context.reset()\n    this.context = this.canvas.getContext('2d')!\n    ${decode}\n    this.context.drawImage(image, 0, 0)\n  }\n}`,
      // The new canvas is on the page before the clear.
      `export async function draw() {\n${made}\ndocument.body.append(tile)\ntile.width = 8\n${decode}\ntile.getContext('2d')!.drawImage(image, 0, 0)\n}`,
      // Its fragment is on the page before the clear, on every path or on one, directly or inside another fragment.
      fragment('document.body.append(fragment)'),
      fragment('if (ready)\n  document.body.append(fragment)'),
      fragment('const outer = document.createDocumentFragment()\nouter.append(fragment)\ndocument.body.append(outer)'),
      // A helper that draws after the wait comes too late.
      draw(`${clear}\n${decode}\npaint(ctx)\n${show}`),
      // A buffer type that also allows a visible canvas, and a buffer that a visible canvas can replace.
      drawTyped('ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D'),
      drawTyped('canvas: HTMLCanvasElement | OffscreenCanvas', context),
      drawTyped('page: CanvasRenderingContext2D, buffer?: OffscreenCanvasRenderingContext2D', 'const ctx = buffer ?? page'),
      `export async function draw(page: CanvasRenderingContext2D, buffer?: OffscreenCanvasRenderingContext2D) {\nconst ctx = buffer ?? page\nctx.reset()\n${decode}\n${show}\n}`,
      drawTyped('page: HTMLCanvasElement, buffer: OffscreenCanvas | null', 'const ctx = (buffer ?? page).getContext(\'2d\')!'),
      drawTyped('page: HTMLCanvasElement, buffer?: OffscreenCanvas', 'const ctx = (buffer?.getContext(\'2d\') ?? page.getContext(\'2d\'))!'),
      drawTyped('page: HTMLCanvasElement, buffer = new OffscreenCanvas(8, 8)', 'const ctx = (buffer ?? page).getContext(\'2d\')!'),
      drawTyped('page: HTMLCanvasElement, buffer?: OffscreenCanvas', 'const ctx = (buffer ? buffer : page).getContext(\'2d\')!'),
      drawTyped('canvas: HTMLCanvasElement | OffscreenCanvas = new OffscreenCanvas(8, 8)', context),
      // These offscreen canvases draw to the page.
      drawTyped('page: HTMLCanvasElement, buffer?: OffscreenCanvas', `const canvas = buffer ?? page.transferControlToOffscreen()\n${context}`),
      drawTyped('page: HTMLCanvasElement, canvas = page.transferControlToOffscreen()', context),
      drawTyped('page: HTMLCanvasElement, canvas: OffscreenCanvas = page.transferControlToOffscreen()', context),
      // The page canvas replaces the buffer that a parameter had.
      drawTyped('page: HTMLCanvasElement, canvas = new OffscreenCanvas(8, 8)', `canvas = page.transferControlToOffscreen()\n${context}`),
      drawTyped('page: HTMLCanvasElement, canvas: OffscreenCanvas = new OffscreenCanvas(8, 8)', `canvas = page.transferControlToOffscreen()\n${context}`),
      drawTyped('page: HTMLCanvasElement, canvas?: OffscreenCanvas', `canvas ??= page.transferControlToOffscreen()\n${context}`),
      drawTyped('page: HTMLCanvasElement', 'const canvas: OffscreenCanvas = page.transferControlToOffscreen()\nconst ctx = canvas.getContext(\'2d\')!'),
    ],
    accepted: [
      draw(`${decode}\n${clear}\n${show}`),
      resize(`${decode}\ncanvas.width += 8\n${show}`),
      resize('canvas.width = await measure()\nctx.fillRect(0, 0, 8, 8)'),
      // The frame is drawn before the wait.
      draw(`${clear}\nctx.fillRect(0, 0, 8, 8)\nawait save()\nctx.fillText('saved', 0, 0)`),
      draw(`while (running) {\n  ${clear}\n  if (visible)\n    ctx.fillRect(0, 0, 8, 8)\n  await nextFrame()\n}`),
      draw(`${clear}\nfor (const image of images)\n  ${show}\nawait save()\nctx.fillText('saved', 0, 0)`),
      draw(`for (${clear}; next();)\n  ctx.fillRect(0, 0, 8, 8)\nawait save()\nctx.fillText('saved', 0, 0)`),
      draw(`${clear}\nimages.forEach(image => ${show})\nawait save()\nctx.fillText('saved', 0, 0)`),
      draw(`function paint() {\n  ctx.fillRect(0, 0, 8, 8)\n}\n${clear}\npaint()\nawait save()\nctx.fillText('saved', 0, 0)`),
      draw(`${clear}\npaint(ctx)\nawait save()\nctx.fillText('saved', 0, 0)`),
      draw(`${clear}\nif (stopped) {\n  await save()\n  return\n}\nctx.fillRect(0, 0, 8, 8)`),
      // The wait belongs to a function that runs later.
      draw(`${clear}\nconst later = async () => {\n  await save()\n}\nctx.fillRect(0, 0, 8, 8)\nreturn later`),
      // Separate canvases.
      `export async function draw(front: CanvasRenderingContext2D, back: CanvasRenderingContext2D) {\nback.clearRect(0, 0, 8, 8)\n${decode}\nfront.drawImage(image, 0, 0)\n}`,
      `export async function draw(tiles: Tile[]) {\nfor (const tile of tiles) {\n  if (tile.empty) {\n    tile.ctx.clearRect(0, 0, 8, 8)\n    continue\n  }\n  ${decode}\n  tile.ctx.drawImage(image, 0, 0)\n}\n}`,
      `export async function draw(front: HTMLCanvasElement, back: HTMLCanvasElement) {\nlet ctx = front.getContext('2d')!\n${clear}\nctx = back.getContext('2d')!\n${decode}\n${show}\n}`,
      `export async function draw(front: HTMLCanvasElement, back: HTMLCanvasElement) {\nlet canvas = front\nlet ctx = canvas.getContext('2d')!\ncanvas = back\n${clear}\nctx = canvas.getContext('2d')!\n${decode}\n${show}\n}`,
      // A field that gets another canvas between the reads, also through an alias.
      rereadField('', 'holder.canvas = back'),
      rereadField('holder.canvas = front', 'holder.canvas = back'),
      rereadField('', 'holder.canvas = back', 'holder.canvas = front'),
      `export async function draw(holder: { canvas: HTMLCanvasElement }, back: HTMLCanvasElement) {\nconst first = holder.canvas\nlet pen = first.getContext('2d')!\nholder.canvas = back\npen.reset()\nconst second = holder.canvas\npen = second.getContext('2d')!\n${decode}\npen.drawImage(image, 0, 0)\n}`,
      // Contexts that name each other.
      `export async function draw(ctx: CanvasRenderingContext2D) {\nlet one = ctx\nlet two = ctx\none = two\ntwo = one\none = one.canvas.getContext('2d')!\none.reset()\none.fill()\n${decode}\n${show}\n}`,
      // Canvases that nobody sees yet.
      `export async function draw() {\n${made}\ntile.width = 8\n${decode}\ntile.getContext('2d')!.drawImage(image, 0, 0)\ndocument.body.append(tile)\n}`,
      `export async function draw() {\nconst figure = document.createElement('figure')\n${made}\nfigure.append(tile)\ntile.width = 8\n${decode}\ntile.getContext('2d')!.drawImage(image, 0, 0)\nreturn figure\n}`,
      fragment('', 'document.body.append(fragment)'),
      fragment('', 'document.body.append(fragment)', 'new DocumentFragment()'),
      // The fragment is empty when it reaches the page, because the canvas moved to another one.
      fragment('const later = document.createDocumentFragment()\nlater.append(tile)\ndocument.body.append(fragment)', 'document.body.append(later)'),
      `const ctx = new OffscreenCanvas(8, 8).getContext('2d')!\nexport async function draw() {\n${clear}\n${decode}\n${show}\n}`,
      `${made}\nexport async function draw(ctx: CanvasRenderingContext2D) {\ntile.width = 8\n${decode}\ntile.getContext('2d')!.drawImage(image, 0, 0)\nctx.drawImage(tile, 0, 0)\n}`,
      // Buffers that a parameter declares, also through an alias, a field, and the canvas of a context.
      drawTyped('ctx: OffscreenCanvasRenderingContext2D'),
      drawTyped('canvas: OffscreenCanvas', context),
      drawTyped('buffer: OffscreenCanvas | null', 'const canvas = buffer\nconst ctx = canvas!.getContext(\'2d\')!\nctx.canvas.width = 8'),
      `export class Painter {\n  constructor(private readonly ctx?: OffscreenCanvasRenderingContext2D) {}\n\n  async draw() {\n    this.ctx?.reset()\n    ${decode}\n    this.ctx?.drawImage(image, 0, 0)\n  }\n}`,
      // A buffer or a new one, and a buffer that a parameter makes by default.
      drawTyped('buffer?: OffscreenCanvas', `const canvas = buffer ?? new OffscreenCanvas(8, 8)\n${context}`),
      drawTyped('buffer?: OffscreenCanvas', `const canvas = buffer ? buffer : new OffscreenCanvas(8, 8)\n${context}`),
      drawTyped('buffer?: OffscreenCanvas', 'const ctx = (buffer?.getContext(\'2d\') ?? new OffscreenCanvas(8, 8).getContext(\'2d\'))!'),
      drawTyped('canvas = new OffscreenCanvas(8, 8)', context),
      drawTyped('canvas: OffscreenCanvas = new OffscreenCanvas(8, 8)', context),
      drawTyped('ctx = new OffscreenCanvas(8, 8).getContext(\'2d\')!'),
      // A new buffer replaces the one that the parameter had, or may keep it.
      drawTyped('canvas = new OffscreenCanvas(8, 8)', `canvas = new OffscreenCanvas(4, 4)\n${context}`),
      drawTyped('canvas: OffscreenCanvas = new OffscreenCanvas(8, 8)', `canvas = resized(canvas)\n${context}`),
      drawTyped('canvas = new OffscreenCanvas(8, 8)', `canvas = canvas ?? new OffscreenCanvas(4, 4)\n${context}`),
      // A WebGL canvas next to a 2D label.
      draw(`const gl = view.getContext('webgl2')!\nview.width = 8\nawait load()\ngl.drawArrays(gl.TRIANGLES, 0, 3)\nctx.fillText('ready', 0, 0)`),
      // Clears and sizes of other things.
      draw(`cache.clear()\nform.reset()\nbox.width = 8\n${decode}\n${show}`),
      'export async function draw(graphics: Graphics) {\ngraphics.reset()\ngraphics.width = 8\nawait load()\ngraphics.fill()\n}',
      'export async function draw() {\nconst store = runtime.getContext()\nstore.reset()\nawait load()\nstore.fill()\n}',
    ],
  },
  'a visible canvas keeps its frame in a component': {
    path: 'packages/stage-ui/src/components/frame.vue',
    rule: 'airi/canvas-frame',
    rejected: [
      vue(`const canvas = useTemplateRef<HTMLCanvasElement>('canvas')\nlet ctx: CanvasRenderingContext2D | null = null\nonMounted(() => {\n  ctx = canvas.value!.getContext('2d')\n})\nasync function draw() {\n  canvas.value!.width = 8\n  ${decode}\n  ctx?.drawImage(image, 0, 0)\n}`),
    ],
    accepted: [
      vue(`const canvas = useTemplateRef<HTMLCanvasElement>('canvas')\nasync function draw() {\n  const ctx = canvas.value?.getContext('2d')\n  ${decode}\n  ctx?.clearRect(0, 0, 8, 8)\n  ctx?.drawImage(image, 0, 0)\n}`),
    ],
  },
}

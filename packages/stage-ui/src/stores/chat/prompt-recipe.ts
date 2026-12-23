import type { Recipe } from '@proj-airi/core-agent'

/** Format rules that the chat renderer needs from every reply. */
export const CHAT_FORMAT_RULES = `${[
  // Only listed languages load in the renderer, so every code block names its language.
  '- For any programming code block, always specify the programming language that supported on @shikijs/rehype on the rendered markdown, eg. ```python ... ```',
  '- Use $$...$$ for inline math.',
  '- Use a separate multiline $$ block for each display equation.',
  '- Use a latex fence for a list of independent one-line equations.',
  '- Use a math fence for one multiline equation or LaTeX environment.',
  '- Do not use single dollar signs as math delimiters.',
].join('\n')}\n`

/**
 * Builds the system prompt of one run: format rules, then the identity of the run's persona.
 *
 * Use when:
 * - A chat run starts. Identity is read for its persona then, so history never stores it.
 */
export function composeSystemPrompt(identity: string) {
  return CHAT_FORMAT_RULES + identity
}

function recipeSteps(recipe: Recipe) {
  const purpose = recipe.description.trim() ? `Purpose: ${recipe.description.trim()}\n` : ''
  return `${purpose}Recipe steps:\n${recipe.instructions.trim()}`
}

/**
 * Prompt part of a session that is a recipe's own space. It follows the identity and stays the same for every run there, so the prefix stays cacheable.
 * The manual of the recipe comes with the task message (see `recipeManualOf`). The recipe reports a result to the conversation.
 */
export function composeRecipeSpacePrompt(recipe: Recipe) {
  const purpose = recipe.description.trim() ? `\n\nPurpose: ${recipe.description.trim()}` : ''
  return `\n\nYou run the recipe "${recipe.name}" in its own space for your conversation with the owner. Each message here is a task from that conversation, with the manual of the recipe. Your reply is the recipe's result: the conversation receives it and decides what to tell the owner, so report what you found or did, briefly.${purpose}`
}

/**
 * Prompt part of a request in which a card of the recipe asks the character. It follows the identity and stays the same
 * for every ask of the recipe, so the prefix stays cacheable. The card's own words arrive in the user message.
 */
export function composeCardAskPrompt(recipe: Recipe) {
  return `\n\nA card of your recipe "${recipe.name}" asks you something. Your reply goes back to the card, not to the chat, and nobody else reads it. You have no tools for this reply. Answer the request in one reply. When the request asks for JSON, write only the JSON. When your JSON has a \`line\`, that field holds what you want to say to the owner with your voice. Write it as one short sentence to say aloud.\n\n${recipeSteps(recipe)}`
}

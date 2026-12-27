/** A caption update sent through the cross-window caption channel. */
export interface CaptionChannelEvent {
  /** Controls whether the overlay appends text or replaces the current source text. */
  operation?: 'append' | 'replace'
  /** Text rendered by the caption overlay. Empty text clears this source, or only the text of `turnKey`. */
  text: string
  /** The turn that the text belongs to. Empty text with a turn removes only the text of that turn. */
  turnKey?: string
  /** Identifies the speaker that owns this caption text. */
  type: 'caption-speaker' | 'caption-assistant'
}

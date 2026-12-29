/** Every message is fixed, so no path, profile, or file content reaches the terminal. */
const messages = {
  'code-altered': 'a code file of the selected AIRI version does not match its hash.',
  'code-missing': 'a code file of the selected AIRI version cannot be read.',
  'command-failed': 'the diagnostic command stopped with an error.',
  'command-missing': 'the selected AIRI version has no diagnostic command.',
  'import-refused': 'the diagnostic command needs code that the selected AIRI version does not list.',
  'installer-invalid': 'the installed AIRI files are damaged or belong to another build. Install AIRI again.',
  'path-unsafe': 'the selected AIRI version has a code file outside its own directory.',
  'profile-invalid': '--profile needs a directory. Write --profile=<directory> for a name that starts with a dash.',
  'selection-unstable': 'an AIRI update changed the selection twice during this command. Try again.',
  'state-malformed': 'the update state of this profile is damaged.',
  'state-unreadable': 'the update state of this profile cannot be read.',
  'state-unsupported': 'the update state of this profile has fields that this installation does not know. Install a newer AIRI.',
  'update-unreadable': 'the files of a downloaded AIRI version cannot be read.',
}

export type RefusalCode = keyof typeof messages

/** The wrapper stops before it runs any further code of the command. */
export class Refusal extends Error {
  readonly code: RefusalCode

  constructor(code: RefusalCode) {
    super(messages[code])
    this.code = code
  }
}

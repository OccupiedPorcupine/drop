// Typed errors so the UI can tell "wrong passphrase" from "tampered data"
// from "the user pressed cancel". Messages never include plaintext.

export class DropError extends Error {
  override name = 'DropError'
}

/** The passphrase didn't decrypt key_check. Nothing else was touched. */
export class WrongPassphraseError extends DropError {
  override name = 'WrongPassphraseError'
  constructor() {
    super('Wrong passphrase')
  }
}

/** AES-GCM authentication failed: wrong key, wrong context (AAD), or tampered bytes. */
export class DecryptError extends DropError {
  override name = 'DecryptError'
}

/** Decrypted data didn't reassemble into what the envelope promised (size or SHA-256). */
export class IntegrityError extends DropError {
  override name = 'IntegrityError'
}

/** An envelope decrypted but its JSON isn't a valid v1 envelope. */
export class InvalidEnvelopeError extends DropError {
  override name = 'InvalidEnvelopeError'
}

export class FileTooLargeError extends DropError {
  override name = 'FileTooLargeError'
}

/** The transfer was cancelled through its AbortSignal. */
export class CancelledError extends DropError {
  override name = 'CancelledError'
  constructor() {
    super('Cancelled')
  }
}

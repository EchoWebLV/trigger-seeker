/** Reject any unsigned mainnet packet outside the reviewed account action. */
export function checkedFunds(
  preview: unknown,
  request: unknown,
  address: string,
  now?: number,
): Promise<Uint8Array>
export function checkedRegistrationSignature(unsigned: Uint8Array, signed: Uint8Array): Uint8Array

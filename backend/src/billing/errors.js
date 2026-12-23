export class BillingError extends Error {
  constructor(status, message, code = 'BILLING_ERROR', details = undefined) {
    super(message)
    this.name = 'BillingError'
    this.status = status
    this.code = code
    this.details = details
  }
}

// Exact arbitrary-precision decimal arithmetic backed by BigInt.
// Never uses IEEE-754 floating-point arithmetic for monetary or credit calculations.

const DECIMAL_RE = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/

function pow10(exponent) {
  if (exponent <= 0) return 1n
  return 10n ** BigInt(exponent)
}

export class Decimal {
  /**
   * @param {bigint} coeff
   * @param {number} scale Non-negative number of fractional digits (value = coeff / 10^scale).
   */
  constructor(coeff, scale = 0) {
    if (typeof coeff !== 'bigint') throw new TypeError('Decimal coefficient must be a BigInt.')
    if (!Number.isSafeInteger(scale) || scale < 0) throw new RangeError('Decimal scale must be a non-negative integer.')
    this.coeff = coeff
    this.scale = scale
  }

  static from(value) {
    if (value instanceof Decimal) return value
    if (typeof value === 'bigint') return new Decimal(value, 0)
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new RangeError(`Invalid decimal number: ${value}`)
      // Convert via string representation; avoid scientific drift when possible.
      return Decimal.from(String(value))
    }
    if (typeof value !== 'string') throw new TypeError(`Cannot convert ${typeof value} to Decimal.`)
    const trimmed = value.trim()
    const match = DECIMAL_RE.exec(trimmed)
    if (!match) throw new RangeError(`Invalid decimal string: "${value}"`)
    const [, sign, intPart, fracPart = '', expPart] = match
    const digits = intPart + fracPart
    let scale = fracPart.length
    let exp = expPart ? Number(expPart) : 0
    if (!Number.isSafeInteger(exp) || Math.abs(exp) > 1000) throw new RangeError(`Decimal exponent out of range: "${value}"`)
    let coeff = BigInt(digits)
    if (exp >= 0) {
      if (exp >= scale) {
        coeff *= pow10(exp - scale)
        scale = 0
      } else {
        scale -= exp
      }
    } else {
      scale += -exp
    }
    if (sign === '-' && coeff !== 0n) coeff = -coeff
    return new Decimal(coeff, scale)
  }

  static zero() {
    return new Decimal(0n, 0)
  }

  static one() {
    return new Decimal(1n, 0)
  }

  isZero() {
    return this.coeff === 0n
  }

  isNegative() {
    return this.coeff < 0n
  }

  isPositive() {
    return this.coeff > 0n
  }

  add(other) {
    const b = Decimal.from(other)
    const scale = Math.max(this.scale, b.scale)
    const left = this.coeff * pow10(scale - this.scale)
    const right = b.coeff * pow10(scale - b.scale)
    return new Decimal(left + right, scale)
  }

  sub(other) {
    const b = Decimal.from(other)
    const scale = Math.max(this.scale, b.scale)
    const left = this.coeff * pow10(scale - this.scale)
    const right = b.coeff * pow10(scale - b.scale)
    return new Decimal(left - right, scale)
  }

  mul(other) {
    const b = Decimal.from(other)
    return new Decimal(this.coeff * b.coeff, this.scale + b.scale)
  }

  cmp(other) {
    const b = Decimal.from(other)
    const scale = Math.max(this.scale, b.scale)
    const left = this.coeff * pow10(scale - this.scale)
    const right = b.coeff * pow10(scale - b.scale)
    return left < right ? -1 : left > right ? 1 : 0
  }

  /**
   * Returns exact ceil(this) as a BigInt.
   */
  ceilBigInt() {
    if (this.scale === 0) return this.coeff
    const divisor = pow10(this.scale)
    if (this.coeff >= 0n) {
      return (this.coeff + divisor - 1n) / divisor
    }
    return this.coeff / divisor
  }

  /**
   * Returns exact ceil(this) as a safe JS integer.
   */
  ceilNumber() {
    const val = this.ceilBigInt()
    const num = Number(val)
    if (!Number.isSafeInteger(num)) throw new RangeError(`Credit amount exceeds safe integer range: ${val.toString()}`)
    return num
  }

  /**
   * Divide this / other and round up to a BigInt (only supports positive divisor).
   */
  divCeilBigInt(other) {
    const b = Decimal.from(other)
    if (b.coeff <= 0n) throw new RangeError('Divisor must be positive.')
    const numerator = this.coeff * pow10(b.scale)
    const denominator = b.coeff * pow10(this.scale)
    if (numerator >= 0n) {
      return (numerator + denominator - 1n) / denominator
    }
    return numerator / denominator
  }

  /**
   * Divide this / other and format with fixed decimal places (half-up rounding).
   */
  divToFixed(other, fractionDigits = 8) {
    const b = Decimal.from(other)
    if (b.coeff === 0n) throw new RangeError('Division by zero.')
    if (!Number.isSafeInteger(fractionDigits) || fractionDigits < 0 || fractionDigits > 18) {
      throw new RangeError('Invalid fractionDigits.')
    }
    const negative = (this.coeff < 0n) !== (b.coeff < 0n)
    const absNum = (this.coeff < 0n ? -this.coeff : this.coeff) * pow10(b.scale + fractionDigits)
    const absDen = (b.coeff < 0n ? -b.coeff : b.coeff) * pow10(this.scale)
    const q = absNum / absDen
    const rem = absNum % absDen
    const rounded = rem * 2n >= absDen ? q + 1n : q
    return formatScaled(negative ? -rounded : rounded, fractionDigits)
  }

  toFixed(fractionDigits = 8) {
    if (!Number.isSafeInteger(fractionDigits) || fractionDigits < 0 || fractionDigits > 18) {
      throw new RangeError('Invalid fractionDigits.')
    }
    if (this.scale === fractionDigits) return formatScaled(this.coeff, fractionDigits)
    if (this.scale < fractionDigits) {
      return formatScaled(this.coeff * pow10(fractionDigits - this.scale), fractionDigits)
    }
    const shift = pow10(this.scale - fractionDigits)
    const negative = this.coeff < 0n
    const abs = negative ? -this.coeff : this.coeff
    const q = abs / shift
    const rem = abs % shift
    const rounded = rem * 2n >= shift ? q + 1n : q
    return formatScaled(negative ? -rounded : rounded, fractionDigits)
  }

  toString() {
    if (this.coeff === 0n) return '0'
    if (this.scale === 0) return this.coeff.toString()
    const negative = this.coeff < 0n
    const abs = (negative ? -this.coeff : this.coeff).toString().padStart(this.scale + 1, '0')
    const intPart = abs.slice(0, abs.length - this.scale)
    const fracPart = abs.slice(abs.length - this.scale).replace(/0+$/, '')
    const prefix = negative ? '-' : ''
    return fracPart ? `${prefix}${intPart}.${fracPart}` : `${prefix}${intPart}`
  }
}

function formatScaled(value, scale) {
  if (scale === 0) return value.toString()
  const negative = value < 0n
  const digits = (negative ? -value : value).toString().padStart(scale + 1, '0')
  const intPart = digits.slice(0, digits.length - scale)
  const fracPart = digits.slice(digits.length - scale)
  return `${negative ? '-' : ''}${intPart}.${fracPart}`
}

export function dec(value) {
  return Decimal.from(value)
}

/**
 * Derives the exact credits-per-USD multiplier from billing config:
 *   usdToInr * creditsPerInr * (1 + markupPercent / 100)
 * Never hardcodes any multiplier.
 */
export function deriveCreditsPerUsd(config) {
  const usdToInr = Decimal.from(config.usdToInr)
  const creditsPerInr = Decimal.from(config.creditsPerInr)
  const markupFactor = Decimal.from(1).add(Decimal.from(config.markupPercent).mul(new Decimal(1n, 2)))
  return usdToInr.mul(creditsPerInr).mul(markupFactor)
}

/**
 * Calculates required credits from provider USD cost using exact decimal math:
 *   providerCostINR = providerCostUSD * usdToInr
 *   sparkleCostINR  = providerCostINR * (1 + markupPercent / 100)
 *   creditsRequired = ceil(sparkleCostINR * creditsPerInr)
 * Rounds up ONLY ONCE after computing the full generation cost.
 */
export function calculateCreditsFromUsd(providerCostUsd, config) {
  const cost = Decimal.from(providerCostUsd)
  if (cost.isNegative()) throw new RangeError('Provider cost cannot be negative.')
  if (cost.isZero()) return 0
  const usdToInr = Decimal.from(config.usdToInr)
  const creditsPerInr = Decimal.from(config.creditsPerInr)
  const markupFactor = Decimal.from(1).add(Decimal.from(config.markupPercent).mul(new Decimal(1n, 2)))
  const sparkleCostInr = cost.mul(usdToInr).mul(markupFactor)
  return sparkleCostInr.mul(creditsPerInr).ceilNumber()
}

/**
 * Calculates allocated credits for a plan price in INR paise.
 * Restricts prices to whole rupees so credit allocations are always exact integers.
 */
export function calculatePlanCreditsFromPaise(pricePaise, config) {
  const paise = typeof pricePaise === 'bigint' ? pricePaise : BigInt(pricePaise)
  if (paise <= 0n) throw new RangeError('Plan price must be positive.')
  if (paise % 100n !== 0n) throw new RangeError('Plan price must be a whole number of rupees.')
  const rupees = paise / 100n
  const credits = rupees * BigInt(config.creditsPerInr)
  const num = Number(credits)
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new RangeError(`Calculated credit allocation exceeds safe integer range: ${credits.toString()}`)
  }
  return num
}

/**
 * Estimates outstanding USD provider liability from outstanding credits using current config.
 */
export function estimateLiabilityUsd(totalOutstandingCredits, config) {
  const credits = Decimal.from(totalOutstandingCredits)
  if (credits.isZero()) return '0.0000'
  const multiplier = deriveCreditsPerUsd(config)
  if (!multiplier.isPositive()) return '0.0000'
  return credits.divToFixed(multiplier, 4)
}

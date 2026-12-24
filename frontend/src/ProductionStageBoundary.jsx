import { Component } from 'react'

// A broken content view must not tear down the long-lived episode conversation.
export class ProductionStageBoundary extends Component {
  state = { error: null }
  static getDerivedStateFromError(error) { return { error } }
  retry = () => {
    this.props.onRetry?.()
    this.setState({ error: null })
  }
  render() {
    if (this.state.error) return (
      <div className="feedback production-stage-feedback" role="alert">
        <h2>This stage couldn't open</h2>
        <p>{this.state.error.message || 'An unexpected error occurred.'}</p>
        <p>Your production conversation and current draft are still available.</p>
        <button className="button button-outline" type="button" onClick={this.retry}>Retry stage</button>
      </div>
    )
    return this.props.children
  }
}

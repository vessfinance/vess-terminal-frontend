import { Component } from 'react';

// Keeps one broken page from taking the whole app, and every open ticket, down with it.
export default class Guard extends Component {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error) {
    console.error('This page stopped', error);
  }
  componentDidUpdate(previous) {
    if (this.state.failed && previous.page !== this.props.page) this.setState({ failed: false });
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return this.props.show ? (
      <div className="offer" role="alert">
        <p>This page stopped working. Your funds and positions are not affected.</p>
        <button type="button" className="outline" onClick={() => this.setState({ failed: false })}>
          Try again
        </button>
      </div>
    ) : null;
  }
}

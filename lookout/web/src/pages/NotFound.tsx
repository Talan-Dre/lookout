import { useDocumentTitle } from '../hooks';
import { Link } from '../router';

export function NotFound() {
  useDocumentTitle('Not found · Lookout');
  return (
    <>
      <h1 className="headline headline--neutral">That page doesn’t exist.</h1>
      <p className="muted">It may have been deleted, or the link is wrong.</p>
      <p>
        <Link to="/" className="back">
          Back to your monitors
        </Link>
      </p>
    </>
  );
}

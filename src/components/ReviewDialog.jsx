export default function ReviewDialog() {
  return (
    <>
      <dialog className="panel" id="reviewDialog" aria-labelledby="reviewTitle" aria-describedby="reviewMessage">
        <form method="dialog">
          <h2 id="reviewTitle"></h2>
          <p id="reviewMessage"></p>
          <button className="btn" value="cancel" autoFocus>
            Cancel
          </button>
          <button className="btn" value="accept" id="reviewAccept">
            Continue
          </button>
        </form>
      </dialog>
    </>
  );
}

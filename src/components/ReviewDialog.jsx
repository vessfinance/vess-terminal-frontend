export default function ReviewDialog() {
  return (
    <>
      <dialog className="panel" id="reviewDialog" aria-labelledby="reviewTitle" aria-describedby="reviewMessage">
        <form method="dialog">
          <h2 id="reviewTitle"></h2>
          <p id="reviewMessage"></p>
          <div className="answers">
            <button className="text" value="cancel" autoFocus>
              Cancel
            </button>
            <button className="cta" value="accept" id="reviewAccept">
              Continue
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}

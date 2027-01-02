## A partner's own site photo builds even when its name shares a word with the privacy sentence (2027-01-01)

- Follow-up to the #990 review. On a job whose partner asked for a document to stay private, the job's own photo that
  shares a word with that sentence is added to the site unchanged and the build goes on.
- A picture the pull request adds stops the build only when it came over with a job merged into this one, or its own
  name says private or confidential. A picture that is the only named file still stops it: no document was read.
- UNPROVEN: no live job has met this case; it is proven by tests on a real git repo.
- After the #999 review: a picture that came over with a merged job also stops the build when it is named after the
  private document (the whole of the document's name, or no word beyond the document's and the sentence's). It goes by
  names: a camera name, a name with another word that leaves out part of the document's, or a resized copy is not seen.

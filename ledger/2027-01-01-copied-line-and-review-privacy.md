## A partner who only copies the OS on a real ask is told once, and a copy is never a yes (2027-01-01)

- A partner's mail that only copies os@ and is about no open job is read once by the model that already reads the
  firm's mail (`readInbound`). It gets one fixed line back, send it to os@, only when that read says it asks the firm
  for work. A plain update, a hello to somebody else, or no model answering: nothing is sent, and the mail is still
  filed. Once per partner per thread, so two partners on one thread are each told. Never to a machine or an outsider,
  and never for mail written to os@ or to the info mailbox.
- A mail Scooter wrote to somebody else, with the system copied, is no longer read as his yes for a chief's change.
- From the #983 review: a landing's review notes stay off the public pull request when fund figures are in a shared
  document, a partner's answer or the card title, and when a shared file cannot be read; a run's report names a repo on
  the card only when it is the job's own repo.
- A job merged into another brings its privacy sentence with it, never its live word (`askReading.ts`, #984 review).
  The sentence is read from the merged job's email reading or its typed-words reading; a merged job nobody has read is
  read first, and while it cannot be, the build waits. A sentence carried from a merged job never stops a build whose
  package holds no file it names.
- Second review: a merge moves the emailed files to the kept job, so the private-document check now reads emailed files
  as it reads Drive files, by name and by text (`request_attachment.merged_from`, 0402). A named document that came over
  and cannot be read stops the build; so does a carried sentence whose merged documents none of its words name.
- Third review: the job's own files need one named document read, no more, and a picture never counts as a file that
  came over. A named picture stops the build only when no named document could be read, or the PR adds those same bytes
  (a resized or re-saved copy is not recognised). A named PDF is read as text.
- A merged job's sentence now stands beside the kept job's own, and files merged in while a job waits go out with it.
- A later copied mail on a thread already answered spends no model read.
- On a private job, or one with no privacy reading, the "Not built" items never go on the public pull request: the PR
  says they are on the card, and the LAND report carries them first.
- The code runner's prompt no longer says its review readings are public; landing only logs them.
- PROVEN by the changed tests on a local D1. UNPROVEN in production, and no end-to-end build was run after a merge.
- Not covered: a moved site takes its new address only for a site whose root wrangler file declares a route; a signature
  domain can still appear as "your words also named X" (a note, blocks nothing).

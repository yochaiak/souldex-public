# Public download verification

Run the unsigned-in audit after changes to the download site or a release:

~~~sh
python3 -B qualification/public-distribution/check.py
~~~

The check verifies the public release archive and checksum bytes, the architecture and setup language in the reviewed source guides, the current Desktop and Enterprise download links in English and Hebrew, and the status of the separate signed installer gate. It never runs a downloaded executable or supplies a credential.

Use the **Verify SOULDEX public distribution** workflow to run the same check on GitHub. When shipping a different source release or signed installer, update the pinned release routes and expected public scope in the checker. Keep the native product qualification as a separate step.

# Save before restore

## Restore dialog

When restoring a save on a running server, show an unchecked **Save before restore** checkbox. Use the same option for restores from the Save library, Autosaves, or History. Below the checkbox, show “Save the current world to the Save library before restoring. This copy stays until you delete it.”

Start each confirmation unchecked. For a stopped server, omit the checkbox. The existing autosave retention choices apply independently.

Checking the box reveals an editable **Save name** field. Prefill it with `pre-restore-YYYY-MM-DD-HH-MM-SS`, using the same UTC timestamp format as **Back up now**. Suggest an available name, adding a numeric suffix if necessary. The user can accept the suggestion or type a name of their own. Apply the manual save naming rules. If the name is invalid or already taken, show the error by the field and let the user edit it before the restore proceeds. Unchecking the box hides the field and skips capture.

## Capture and restore

When checked, capture the live world using the same mechanism as **Back up now**. Verify and publish the copy before stopping the running game to restore the selected save. If the capture fails, keep the game running and explain the failure. If the capture succeeds and the restore later fails, keep the copy available in the library.

## Retention approaches

Keep every requested capture as a distinct **Manual save** until the user deletes it. Scheduled backup rotation and autosave retention apply to their respective files. Repeated restores to the same target each get a fresh copy.

We considered keeping only the last pre-restore copy per server. After several restores, that would discard the copy that could take the player back to the world they started from.

## Finding a copy

Show the chosen name and capture time in the Save library. Provide the existing **Download**, **Restore**, and **Delete** actions. Link to the capture by its identity from its restore event in History, so a custom name still leads to the right copy. After deletion, the event can still show that a capture was made and deleted.

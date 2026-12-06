1. In batch generation, each generation is triggered only when the previous generation is completed. It shouldn't behave like that. Send generation request as soon as the frontend makes that request.

2. Now create visual handbook and director's handbook
    Visual handbook: sets the overall visual style of the generation in the entire project. depending on the handbook, the look and feel of image and video generation is effected. The visual instructions in video generation prompt is decided by the handbook.

    Direct's handbook: Sets the overall flow of directive decisions. It impacts director manual and storyboard table. 

3. The prompt generation in video workspace should be based on the model selected. There are methods to write the best prompts for specific models, use those.

4. Depending on the language of the story, the prompt in video workspace should indicate the language for the generated speech.

5. Also give multiple options for image generation as given in video workspace.

6. The preview options for assets have a very small modal, a bigger modal would be better.

7. In video workspace, the takes section is not responsive and the card should also have a option for full screen and select.

8. Give an option to stitch all the selected videos in each panel together. The stitching to be done programatically and not using any llm calls.

9. Add audit phase in storyboard table phase, but this audit should only be done only when the user thinks the storyboard table is usable.

10. Whenever toast notification is fired, the entire page reloads. This shouldn't happen.

11. Every state change and db write reloads the whole page, use optimistic update and don't reload the entire page.
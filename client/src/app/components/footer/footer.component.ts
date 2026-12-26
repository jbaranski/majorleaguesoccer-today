import { Component, ChangeDetectionStrategy } from '@angular/core';

@Component({
  selector: 'app-footer',
  imports: [],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <hr class="border-0 border-t border-gray-200 my-4" />
    <div class="text-center text-gray-500 text-base mt-4 mb-3">
      Want team specific fixtures added to your calendar? Check out
      <a
        href="https://mlscalendar.jeffsoftware.com/"
        target="_blank"
        rel="noopener"
        class="text-blue-500 hover:underline"
        >https://mlscalendar.jeffsoftware.com</a
      >.
    </div>
    <div class="text-center text-gray-500 text-base mt-4 mb-3">
      <a
        href="https://github.com/jbaranski/majorleaguesoccer-today"
        target="_blank"
        rel="noopener"
        class="text-blue-500 hover:underline"
        >Source code</a
      >
      used to generate the daily fixture list is free and open source :)
    </div>
    <div class="text-center text-gray-500 text-sm font-light">
      Copyright 2026
      <a
        href="https://www.jeffsoftware.com"
        target="_blank"
        rel="noopener"
        class="text-blue-500 hover:underline font-normal"
        >Jeff Software</a
      >
    </div>
  `
})
export class FooterComponent {}

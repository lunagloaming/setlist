import { Component, input } from '@angular/core';

/** Square placeholder artwork. */
@Component({
  selector: 'app-cover',
  template: '',
  host: { '[style.background]': 'color()', '[style.width.px]': 'size()', '[style.height.px]': 'size()' },
  styles: `:host { display: block; flex: none; border-radius: 4px; }`,
})
export class Cover {
  readonly color = input.required<string>();
  readonly size = input(40);
}

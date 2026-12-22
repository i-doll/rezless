import {tableSortControls} from '@githubnext/projections-sdk/kit'
import type {Entity} from '@githubnext/projections-sdk/kit'
import {ContentView, DataTable, EmptyDomain, useTableProps} from '@githubnext/projections-sdk/kit/react'
import type {DataTableColumn, RendererProps, ViewOptions} from '@githubnext/projections-sdk/kit/react'

const field = (key: string) => (entity: Entity) => {
  const value = entity.data?.[key]
  return typeof value === 'string' ? value : 'not listed'
}

const columns: DataTableColumn<Entity>[] = [
  {id: 'form', label: 'Command form', value: entity => entity.label, font: 'code', wrap: true},
  {id: 'contract', label: 'Contract', value: field('contract'), font: 'code'},
  {id: 'kokua', label: 'Kokua RLV', value: field('kokua')},
  {id: 'rlva', label: 'Firestorm RLVa', value: field('rlva')},
  {id: 'comparison', label: 'Comparison', value: field('comparison')},
]

export const options: ViewOptions = {
  scope: {layout: 'fold'},
  controls: tableSortControls({columns, changesFirstDefault: true}),
  nouns: {form: {singular: 'command form', plural: 'command forms'}},
}

export function View(props: RendererProps) {
  const table = useTableProps(props)
  if (!props.model.entities.length) return <EmptyDomain>This extraction has no RLV command forms.</EmptyDomain>
  return (
    <ContentView>
      <DataTable {...table} label="RLV command forms" noun="command forms" columns={columns} rows={props.model.entities} />
    </ContentView>
  )
}
